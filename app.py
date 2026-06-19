from __future__ import annotations

import json
import math
import mimetypes
import os
import re
import sys
import traceback
import csv
import gzip
import threading
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse

import requests
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter

try:
    import MetaTrader5 as mt5
except Exception:  # noqa: BLE001
    mt5 = None


BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"


def load_config() -> dict[str, Any]:
    with CONFIG_PATH.open("r", encoding="utf-8") as file:
        return json.load(file)


def save_config(config: dict[str, Any]) -> None:
    temp_path = CONFIG_PATH.with_name(f"{CONFIG_PATH.stem}.{os.getpid()}.tmp{CONFIG_PATH.suffix}")
    with temp_path.open("w", encoding="utf-8") as file:
        json.dump(config, file, ensure_ascii=False, indent=2)
        file.write("\n")
    temp_path.replace(CONFIG_PATH)


CONFIG = load_config()
DATA_FILE = BASE_DIR / CONFIG["data_file"]
DATA_FILE_LOCK = threading.RLock()
MONTH_CODES = "FGHJKMNQUVXZ"
HISTORY_CACHE: dict[str, Any] = {"key": None, "rows": None}
MT5_DTE_ANALYSIS_CACHE_LOCK = threading.RLock()
MT5_DTE_ANALYSIS_CACHE: dict[str, Any] = {"key": None, "payload": None}
CARRY_INPUTS_CACHE_LOCK = threading.RLock()
CARRY_INPUTS_CACHE: dict[str, Any] = {"key": None, "payload": None}
HTTP_TIMEOUT = 15
REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ArbitrageGold/1.0"
}
TREASURY_YIELD_CURVE_URL = (
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml"
)
TREASURY_YIELD_CURVE_DATA_KEY = "daily_treasury_yield_curve"
CME_STORAGE_FEES_URL = "https://www.cmegroup.com/education/brochures-and-handbooks/storage-providers-and-fees"
CME_RULEBOOK_CHAPTER_7_URL = "https://www.cmegroup.com/rulebook/NYMEX/1/7.pdf"
CME_PRECIOUS_METALS_DELIVERY_URL = (
    "https://www.cmegroup.com/trading/metals/files/precious-metals-physical-delivery-process-2025.pdf"
)
TEXAS_BULLION_PRICING_URL = "https://texasbulliondepository.gov/pricing"
TEXAS_BULLION_INSURANCE_URL = "https://texasbulliondepository.gov/depository-insurance"
LBMA_VAULTING_GUIDELINES_URL = (
    "https://www.lbma.org.uk/market-standards/vaulting/vaults-best-practice-guidelines"
)
WGC_GOLD_DEPOSIT_RATES_URL = "https://www.gold.org/goldhub/research/gold-deposit-rates-guidance-paper"
LBMA_OTC_LENDING_URL = "https://www.lbma.org.uk/publications/the-otc-guide/lending-and-borrowing-metal"
NBER_THEORY_OF_STORAGE_URL = "https://www.nber.org/system/files/working_papers/w13249/w13249.pdf"
CME_GC_CONTRACT_SIZE_OZ = 100.0
CME_GC_MAX_STORAGE_PER_MONTH = 20.0
CARRY_RATE_FIELDS = [
    "risk_free_rate",
    "storage_rate",
    "insurance_rate",
    "lease_rate",
    "convenience_yield",
]
CARRY_RATE_MODE_FIELDS = {field: f"{field}_mode" for field in CARRY_RATE_FIELDS}
CARRY_RATE_DEFAULT_MODES = {
    "risk_free_rate": "source",
    "storage_rate": "manual",
    "insurance_rate": "manual",
    "lease_rate": "manual",
    "convenience_yield": "manual",
}
TREASURY_TENOR_FIELDS = [
    ("1M", 30, "BC_1MONTH"),
    ("2M", 60, "BC_2MONTH"),
    ("3M", 91, "BC_3MONTH"),
    ("4M", 122, "BC_4MONTH"),
    ("6M", 183, "BC_6MONTH"),
    ("1Y", 365, "BC_1YEAR"),
    ("2Y", 730, "BC_2YEAR"),
    ("3Y", 1095, "BC_3YEAR"),
    ("5Y", 1825, "BC_5YEAR"),
    ("7Y", 2555, "BC_7YEAR"),
    ("10Y", 3650, "BC_10YEAR"),
    ("20Y", 7300, "BC_20YEAR"),
    ("30Y", 10950, "BC_30YEAR"),
]
MT5_COST_METADATA_FIELDS = [
    "description",
    "path",
    "currency_base",
    "currency_profit",
    "currency_margin",
    "trade_contract_size",
    "trade_tick_size",
    "trade_tick_value",
    "trade_tick_value_profit",
    "trade_tick_value_loss",
    "trade_calc_mode",
    "trade_mode",
    "swap_mode",
    "swap_long",
    "swap_short",
    "swap_rollover3days",
    "swap_sunday",
    "swap_monday",
    "swap_tuesday",
    "swap_wednesday",
    "swap_thursday",
    "swap_friday",
    "swap_saturday",
    "margin_initial",
    "margin_maintenance",
]
MT5_PLACEHOLDERS = {
    "",
    "0",
    "12345678",
    "87654321",
    "11223344",
    "your_password_here",
    "Broker-Live",
    "Broker-Live-2",
    "Broker-Live-3",
}


def data_file_locked(func):
    def wrapper(*args, **kwargs):
        with DATA_FILE_LOCK:
            return func(*args, **kwargs)

    return wrapper


def clear_runtime_caches() -> None:
    with DATA_FILE_LOCK:
        HISTORY_CACHE["key"] = None
        HISTORY_CACHE["rows"] = None
    with MT5_DTE_ANALYSIS_CACHE_LOCK:
        MT5_DTE_ANALYSIS_CACHE["key"] = None
        MT5_DTE_ANALYSIS_CACHE["payload"] = None
    with CARRY_INPUTS_CACHE_LOCK:
        CARRY_INPUTS_CACHE["key"] = None
        CARRY_INPUTS_CACHE["payload"] = None


def reload_runtime_config() -> None:
    global CONFIG, DATA_FILE
    CONFIG = load_config()
    DATA_FILE = BASE_DIR / CONFIG["data_file"]
    clear_runtime_caches()


def save_workbook(workbook) -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    temp_path = DATA_FILE.with_name(f"{DATA_FILE.stem}.{os.getpid()}.tmp{DATA_FILE.suffix}")
    workbook.save(temp_path)
    temp_path.replace(DATA_FILE)


def is_mt5_provider() -> bool:
    return CONFIG.get("data_source", {}).get("provider") == "mt5"


def is_mt5_history_provider() -> bool:
    return CONFIG.get("data_source", {}).get("history_provider") == "mt5"


def parse_iso_date(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError:
        return None


def local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_treasury_decimal(value: str | None) -> float | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def fetch_treasury_yield_curve() -> dict[str, Any]:
    year = datetime.now(timezone.utc).year
    url = (
        f"{TREASURY_YIELD_CURVE_URL}"
        f"?data={TREASURY_YIELD_CURVE_DATA_KEY}&field_tdr_date_value={year}"
    )
    response = requests.get(url, headers=REQUEST_HEADERS, timeout=HTTP_TIMEOUT)
    response.raise_for_status()

    root = ET.fromstring(response.content)
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "m": "http://schemas.microsoft.com/ado/2007/08/dataservices/metadata",
        "d": "http://schemas.microsoft.com/ado/2007/08/dataservices",
    }
    entries: list[dict[str, str]] = []
    for entry in root.findall("atom:entry", ns):
        properties = entry.find("atom:content/m:properties", ns)
        if properties is None:
            continue
        fields = {local_name(child.tag): (child.text or "") for child in list(properties)}
        if fields:
            entries.append(fields)

    if not entries:
        raise RuntimeError("U.S. Treasury yield curve feed returned no rows")

    def row_date(row: dict[str, str]) -> datetime:
        parsed = parse_iso_date(row.get("NEW_DATE"))
        return parsed or datetime.min

    latest = max(entries, key=row_date)
    as_of = row_date(latest)
    curve = []
    for tenor, days, field in TREASURY_TENOR_FIELDS:
        percent_value = parse_treasury_decimal(latest.get(field))
        if percent_value is None:
            continue
        curve.append(
            {
                "tenor": tenor,
                "days": days,
                "rate": percent_value / 100,
                "rate_percent": percent_value,
            }
        )

    if not curve:
        raise RuntimeError("U.S. Treasury yield curve feed returned no usable tenor rates")

    feed_updated = root.findtext("atom:updated", default="", namespaces=ns)
    return {
        "source": "U.S. Treasury Daily Treasury Par Yield Curve Rates",
        "source_url": url,
        "as_of": as_of.date().isoformat(),
        "feed_updated_at": feed_updated,
        "curve": curve,
    }


def latest_history_spot_price() -> float | None:
    try:
        rows = read_history(limit=1, compact=True)
    except Exception:  # noqa: BLE001
        return None
    for row in reversed(rows):
        try:
            value = float(row.get("spot_price"))
        except (TypeError, ValueError):
            continue
        if value > 0:
            return value
    return None


def cme_storage_benchmark(spot_price: float | None) -> dict[str, Any]:
    annual_cost = CME_GC_MAX_STORAGE_PER_MONTH * 12
    rate = None
    if spot_price and spot_price > 0:
        rate = annual_cost / (CME_GC_CONTRACT_SIZE_OZ * spot_price)
    return {
        "label": "CME GC max storage benchmark",
        "rate": rate,
        "monthly_fee_per_contract": CME_GC_MAX_STORAGE_PER_MONTH,
        "contract_size_oz": CME_GC_CONTRACT_SIZE_OZ,
        "annual_cost_per_contract": annual_cost,
        "spot_price": spot_price,
        "source": "CME Group Rulebook Chapter 7",
        "source_url": CME_RULEBOOK_CHAPTER_7_URL,
        "note": (
            "CME lists Gold (GC) maximum storage at $20 per contract; "
            "CME delivery examples prorate monthly storage by delivery days."
        ),
    }


def carry_source_references(treasury: dict[str, Any] | None) -> list[dict[str, str]]:
    references = [
        {
            "label": "U.S. Treasury par yield curve",
            "url": treasury["source_url"] if treasury else TREASURY_YIELD_CURVE_URL,
            "topic": "risk-free",
        },
        {
            "label": "CME storage providers and fees",
            "url": CME_STORAGE_FEES_URL,
            "topic": "storage",
        },
        {
            "label": "CME Rulebook Chapter 7",
            "url": CME_RULEBOOK_CHAPTER_7_URL,
            "topic": "storage",
        },
        {
            "label": "CME precious-metals delivery process",
            "url": CME_PRECIOUS_METALS_DELIVERY_URL,
            "topic": "storage",
        },
        {
            "label": "Texas Bullion Depository pricing",
            "url": TEXAS_BULLION_PRICING_URL,
            "topic": "storage/insurance",
        },
        {
            "label": "Texas Bullion Depository insurance",
            "url": TEXAS_BULLION_INSURANCE_URL,
            "topic": "insurance",
        },
        {
            "label": "LBMA vaulting best-practice guidelines",
            "url": LBMA_VAULTING_GUIDELINES_URL,
            "topic": "insurance",
        },
        {
            "label": "World Gold Council gold deposit rates",
            "url": WGC_GOLD_DEPOSIT_RATES_URL,
            "topic": "lease",
        },
        {
            "label": "LBMA OTC guide: lending and borrowing metal",
            "url": LBMA_OTC_LENDING_URL,
            "topic": "lease",
        },
        {
            "label": "NBER theory of storage paper",
            "url": NBER_THEORY_OF_STORAGE_URL,
            "topic": "convenience yield",
        },
    ]
    return references


def component_references(references: list[dict[str, str]], *topics: str) -> list[dict[str, str]]:
    wanted = set(topics)
    return [
        reference
        for reference in references
        if any(topic in str(reference.get("topic", "")) for topic in wanted)
    ]


def carry_rate_mode(config: dict[str, Any], field: str) -> str:
    mode = str(config.get(CARRY_RATE_MODE_FIELDS[field]) or CARRY_RATE_DEFAULT_MODES[field]).strip().lower()
    return mode if mode in {"source", "manual"} else CARRY_RATE_DEFAULT_MODES[field]


def carry_manual_rate(config: dict[str, Any], field: str) -> float:
    return as_float(config.get(field)) or 0.0


def carry_source_rate(field: str, storage_benchmark: dict[str, Any]) -> float | None:
    if field == "storage_rate":
        return as_float(storage_benchmark.get("rate"))
    if field in {"insurance_rate", "lease_rate", "convenience_yield"}:
        return 0.0
    return None


def apply_carry_input_modes(
    config: dict[str, Any],
    treasury: dict[str, Any] | None,
    storage_benchmark: dict[str, Any],
) -> dict[str, Any]:
    model = dict(config)
    risk_mode = carry_rate_mode(config, "risk_free_rate")
    model["risk_free_rate_mode"] = risk_mode
    model["risk_free_rate"] = carry_manual_rate(config, "risk_free_rate")
    model.pop("risk_free_curve", None)
    if risk_mode == "source" and treasury:
        model["risk_free_curve"] = treasury["curve"]
        model["risk_free_rate_source"] = treasury["source"]
        model["risk_free_rate_source_url"] = treasury["source_url"]
        model["risk_free_rate_as_of"] = treasury["as_of"]

    for field in ["storage_rate", "insurance_rate", "lease_rate", "convenience_yield"]:
        mode = carry_rate_mode(config, field)
        manual_rate = carry_manual_rate(config, field)
        source_rate = carry_source_rate(field, storage_benchmark)
        model[CARRY_RATE_MODE_FIELDS[field]] = mode
        model[field] = source_rate if mode == "source" and source_rate is not None else manual_rate
    return model


def build_carry_inputs() -> dict[str, Any]:
    cache_key = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H")
    with CARRY_INPUTS_CACHE_LOCK:
        if CARRY_INPUTS_CACHE["key"] == cache_key and CARRY_INPUTS_CACHE["payload"] is not None:
            return CARRY_INPUTS_CACHE["payload"]

    configured_model = dict(CONFIG.get("fair_value_cost_of_carry", {}))
    errors: list[str] = []
    treasury: dict[str, Any] | None = None
    spot_price = latest_history_spot_price()
    storage_benchmark = cme_storage_benchmark(spot_price)
    try:
        treasury = fetch_treasury_yield_curve()
    except Exception as exc:  # noqa: BLE001
        errors.append(str(exc))

    base_model = apply_carry_input_modes(configured_model, treasury, storage_benchmark)
    references = carry_source_references(treasury)
    risk_free_mode = carry_rate_mode(configured_model, "risk_free_rate")
    storage_mode = carry_rate_mode(configured_model, "storage_rate")
    insurance_mode = carry_rate_mode(configured_model, "insurance_rate")
    lease_mode = carry_rate_mode(configured_model, "lease_rate")
    convenience_mode = carry_rate_mode(configured_model, "convenience_yield")
    components = [
        {
            "key": "risk_free_rate",
            "label": "Risk-free rate",
            "rate": base_model.get("risk_free_rate"),
            "manual_rate": carry_manual_rate(configured_model, "risk_free_rate"),
            "source_rate": None,
            "source_available": treasury is not None,
            "mode": risk_free_mode,
            "source": treasury["source"] if treasury else "Config fallback",
            "source_url": treasury["source_url"] if treasury else None,
            "as_of": treasury["as_of"] if treasury else None,
            "note": (
                "Treasury curve by DTE; manual value is fallback/saved override"
                if risk_free_mode == "source" and treasury
                else "Manual flat annual risk-free rate"
            ),
            "status": "official" if risk_free_mode == "source" and treasury else "manual",
            "references": component_references(references, "risk-free"),
        },
        {
            "key": "storage_rate",
            "label": "Storage",
            "rate": base_model.get("storage_rate"),
            "manual_rate": carry_manual_rate(configured_model, "storage_rate"),
            "source_rate": storage_benchmark.get("rate"),
            "source_available": storage_benchmark.get("rate") is not None,
            "mode": storage_mode,
            "source": "CME Group COMEX storage references",
            "source_url": CME_STORAGE_FEES_URL,
            "as_of": None,
            "note": (
                "Model input is configurable. CME references provide the GC warehouse-fee benchmark; "
                "use broker/depository quotes for account-specific storage."
            ),
            "status": "sourced" if storage_mode == "source" else "manual",
            "benchmark": storage_benchmark,
            "references": component_references(references, "storage"),
        },
        {
            "key": "insurance_rate",
            "label": "Insurance",
            "rate": base_model.get("insurance_rate"),
            "manual_rate": carry_manual_rate(configured_model, "insurance_rate"),
            "source_rate": 0.0,
            "source_available": True,
            "mode": insurance_mode,
            "source": "Texas Bullion Depository and LBMA vaulting guidance",
            "source_url": TEXAS_BULLION_INSURANCE_URL,
            "as_of": None,
            "note": (
                "Insurance is often bundled into professional storage/custody fees; "
                "source mode uses 0% separate overlay, manual mode uses your conservative overlay."
            ),
            "status": "sourced" if insurance_mode == "source" else "manual",
            "references": component_references(references, "insurance"),
        },
        {
            "key": "lease_rate",
            "label": "Lease rate",
            "rate": base_model.get("lease_rate"),
            "manual_rate": carry_manual_rate(configured_model, "lease_rate"),
            "source_rate": 0.0,
            "source_available": True,
            "mode": lease_mode,
            "source": "World Gold Council and LBMA OTC guide",
            "source_url": WGC_GOLD_DEPOSIT_RATES_URL,
            "as_of": None,
            "note": (
                "Gold lease/deposit rates are OTC and not available as a free live public benchmark; "
                "source mode uses 0% until paid data or desk quotes are configured."
            ),
            "status": "researched" if lease_mode == "source" else "manual",
            "references": component_references(references, "lease"),
        },
        {
            "key": "convenience_yield",
            "label": "Convenience yield",
            "rate": base_model.get("convenience_yield"),
            "manual_rate": carry_manual_rate(configured_model, "convenience_yield"),
            "source_rate": 0.0,
            "source_available": True,
            "mode": convenience_mode,
            "source": "Cost-of-carry inference from spot/futures basis",
            "source_url": NBER_THEORY_OF_STORAGE_URL,
            "as_of": None,
            "note": (
                "Not directly quoted as an independent market feed; infer from futures basis only "
                "when you want the model to fit observed market prices. Source mode keeps this at 0%."
            ),
            "status": "model" if convenience_mode == "source" else "manual",
            "references": component_references(references, "convenience yield"),
        },
    ]

    payload = {
        "status": "ok" if not errors else "partial",
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "method": "cost_of_carry",
        "model": base_model,
        "components": components,
        "treasury": treasury,
        "references": references,
        "researched_at": datetime.now(timezone.utc).date().isoformat(),
        "errors": errors,
    }
    with CARRY_INPUTS_CACHE_LOCK:
        CARRY_INPUTS_CACHE["key"] = cache_key
        CARRY_INPUTS_CACHE["payload"] = payload
    return payload


def load_env_file(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.exists():
        return env
    with path.open("r", encoding="utf-8") as file:
        for line in file:
            text = line.strip()
            if not text or text.startswith("#") or "=" not in text:
                continue
            key, value = text.split("=", 1)
            env[key.strip()] = value.strip().strip('"').strip("'")
    return env


def load_mt5_env() -> dict[str, str]:
    sibling_env = BASE_DIR.parent / "MT5 Spread Master" / ".env"
    env = load_env_file(sibling_env)
    env.update(load_env_file(BASE_DIR / ".env"))
    env.update(os.environ)
    return env


def has_real_credentials(login: str | None, password: str | None, server: str | None) -> bool:
    values = [str(login or "").strip(), str(password or "").strip(), str(server or "").strip()]
    return all(values) and not any(value in MT5_PLACEHOLDERS for value in values)


def mt5_terminal_settings(name: str) -> dict[str, str | None]:
    mt5_config = CONFIG.get("mt5", {}).get(name, {})
    env = load_mt5_env()
    path = env.get(mt5_config.get("path_env", ""), mt5_config.get("path", ""))
    login = env.get(mt5_config.get("login_env", ""), "")
    password = env.get(mt5_config.get("password_env", ""), "")
    server = env.get(mt5_config.get("server_env", ""), "")
    return {
        "path": path,
        "login": login,
        "password": password,
        "server": server,
    }


def initialize_mt5_terminal(name: str) -> None:
    if mt5 is None:
        raise RuntimeError("MetaTrader5 package is not installed in this Python runtime")
    settings = mt5_terminal_settings(name)
    path = str(settings.get("path") or "")
    login = str(settings.get("login") or "")
    password = str(settings.get("password") or "")
    server = str(settings.get("server") or "")
    if has_real_credentials(login, password, server):
        ok = mt5.initialize(path=path, login=int(login), password=password, server=server)
    else:
        ok = mt5.initialize(path=path)
    if not ok:
        raise RuntimeError(f"MT5 {name} init failed: {mt5.last_error()}")


def mt5_timestamp(raw_time: Any) -> str | None:
    numeric = as_float(raw_time)
    if numeric is None or numeric <= 0:
        return None
    return datetime.fromtimestamp(int(numeric), tz=timezone.utc).isoformat()


def mt5_tick_to_price(symbol: str, prefer_last: bool = False) -> dict[str, Any]:
    if not mt5.symbol_select(symbol, True):
        raise RuntimeError(f"MT5 symbol_select failed for {symbol}: {mt5.last_error()}")
    tick = mt5.symbol_info_tick(symbol)
    if tick is None:
        raise RuntimeError(f"MT5 tick unavailable for {symbol}: {mt5.last_error()}")
    bid = as_float(getattr(tick, "bid", None))
    ask = as_float(getattr(tick, "ask", None))
    last = as_float(getattr(tick, "last", None))
    if prefer_last and last is not None and last > 0:
        price = last
        price_kind = "last"
    elif bid is not None and ask is not None and bid > 0 and ask > 0:
        price = (bid + ask) / 2
        price_kind = "mid"
    elif last is not None and last > 0:
        price = last
        price_kind = "last"
    elif bid is not None and bid > 0:
        price = bid
        price_kind = "bid"
    elif ask is not None and ask > 0:
        price = ask
        price_kind = "ask"
    else:
        raise RuntimeError(f"MT5 tick for {symbol} has no usable price")
    volume = as_float(getattr(tick, "volume_real", None)) or as_float(getattr(tick, "volume", None))
    return {
        "price": round_price(price),
        "source": f"mt5_tick_{price_kind}:{symbol}",
        "updated_at": mt5_timestamp(getattr(tick, "time", None)),
        "volume": volume,
    }


def normalize_gold_futures_symbol(raw_symbol: Any) -> dict[str, str]:
    text = str(raw_symbol or "").strip().upper().replace(" ", "")
    if not text:
        raise ValueError("Symbol is required")
    if text.endswith(".CMX"):
        text = text[:-4]
    if text.startswith("CMX."):
        text = text[4:]

    match = re.fullmatch(rf"(?:(GCE|MGC))?([{MONTH_CODES}])(\d{{1,2}})", text)
    if not match:
        raise ValueError("Use a Gold futures symbol like GCEZ27, Z27, or CMX.GCEZ7")
    raw_prefix, month_code, raw_year = match.groups()
    prefix = raw_prefix or "GCE"
    year_two_digits = raw_year if len(raw_year) == 2 else f"2{raw_year}"
    code = f"{prefix}{month_code}{year_two_digits}"
    mt5_symbol = f"CMX.{prefix}{month_code}{year_two_digits[-1]}"
    contract_name = "Gold 100 oz" if prefix == "GCE" else "Micro Gold"
    return {
        "code": code,
        "label": f"{mt5_symbol} {contract_name}",
        "yahoo_symbol": f"{code}.CMX",
        "mt5_symbol": mt5_symbol,
    }


def lookup_mt5_contract_meta(symbol: str) -> dict[str, Any]:
    initialize_mt5_terminal("mts")
    try:
        if not mt5.symbol_select(symbol, True):
            raise RuntimeError(f"MT5 symbol_select failed for {symbol}: {mt5.last_error()}")
        info = mt5.symbol_info(symbol)
        if info is None:
            raise RuntimeError(f"MT5 symbol_info unavailable for {symbol}: {mt5.last_error()}")
        expiration_time = as_float(getattr(info, "expiration_time", None))
        if expiration_time is None or expiration_time <= 0:
            raise RuntimeError(f"MT5 symbol {symbol} has no expiration_time")
        expiration_dt = datetime.fromtimestamp(int(expiration_time), tz=timezone.utc)
        description = str(getattr(info, "description", "") or "").strip()
        return {
            "expiration_time": int(expiration_time),
            "expiration": expiration_dt.date().isoformat(),
            "description": description,
        }
    finally:
        mt5.shutdown()


def update_config_contract_symbol(current_code: str, raw_symbol: Any) -> dict[str, Any]:
    normalized = normalize_gold_futures_symbol(raw_symbol)
    meta = lookup_mt5_contract_meta(normalized["mt5_symbol"])
    with DATA_FILE_LOCK:
        config = load_config()
        contracts = config.get("contracts", [])
        index = next(
            (item_index for item_index, item in enumerate(contracts) if item.get("code") == current_code),
            None,
        )
        if index is None:
            raise ValueError(f"Unknown contract code: {current_code}")
        for item_index, item in enumerate(contracts):
            if item_index == index:
                continue
            if item.get("code") == normalized["code"]:
                raise ValueError(f"{normalized['code']} is already used in another slot")
            if item.get("mt5_symbol") == normalized["mt5_symbol"]:
                raise ValueError(f"{normalized['mt5_symbol']} is already used in another slot")
        previous = dict(contracts[index])
        label = normalized["label"]
        if meta.get("description"):
            label = f"{normalized['mt5_symbol']} {meta['description']}".strip()
        updated = {
            **previous,
            **normalized,
            "label": label,
            "expiration": meta["expiration"],
            "expiration_time": meta["expiration_time"],
        }
        contracts[index] = updated
        save_config(config)
        reload_runtime_config()
        ensure_workbook()
        return {"previous": previous, "updated": updated}


def mt5_history_cache_dir() -> Path:
    configured = CONFIG.get("mt5", {}).get("history_cache_dir", "")
    path = Path(str(configured))
    if not path.is_absolute():
        path = BASE_DIR / path
    return path.resolve()


def read_mt5_cached_series(symbol: str) -> list[dict[str, Any]]:
    path = mt5_history_cache_dir() / f"{symbol}.csv"
    if not path.exists():
        return []
    rows: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        for row in reader:
            raw_time = as_float(row.get("time"))
            close = as_float(row.get("close"))
            if raw_time is None or close is None:
                continue
            rows.append({"time": int(raw_time), "close": close, "source": "mt5_cache"})
    rows.sort(key=lambda item: item["time"])
    return rows


def write_mt5_cached_series(symbol: str, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    cache_dir = mt5_history_cache_dir()
    cache_dir.mkdir(parents=True, exist_ok=True)
    path = cache_dir / f"{symbol}.csv"
    existing = {row["time"]: row for row in read_mt5_cached_series(symbol)}
    for row in rows:
        existing[int(row["time"])] = row
    merged = [existing[key] for key in sorted(existing)]
    with path.open("w", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=["time", "close"])
        writer.writeheader()
        for row in merged:
            writer.writerow({"time": int(row["time"]), "close": row["close"]})


def mt5_timeframe_name() -> str:
    value = str(CONFIG.get("mt5", {}).get("history_timeframe", "M5")).upper()
    return value


def mt5_timeframe() -> Any:
    value = mt5_timeframe_name()
    mapping = {
        "M1": getattr(mt5, "TIMEFRAME_M1", None),
        "M5": getattr(mt5, "TIMEFRAME_M5", None),
        "M15": getattr(mt5, "TIMEFRAME_M15", None),
        "H1": getattr(mt5, "TIMEFRAME_H1", None),
        "D1": getattr(mt5, "TIMEFRAME_D1", None),
    }
    timeframe = mapping.get(value)
    if timeframe is None:
        raise RuntimeError(f"Unsupported MT5 timeframe: {value}")
    return timeframe


def mt5_timeframe_seconds() -> int:
    mapping = {
        "M1": 60,
        "M5": 300,
        "M15": 900,
        "H1": 3600,
        "D1": 86400,
    }
    return mapping.get(mt5_timeframe_name(), 300)


def mt5_backfill_note() -> str:
    return f"mt5_backfill_{mt5_timeframe_name().lower()}"


def fetch_mt5_history_symbol(symbol: str, terminal: str, count: int) -> list[dict[str, Any]]:
    initialize_mt5_terminal(terminal)
    try:
        if not mt5.symbol_select(symbol, True):
            raise RuntimeError(f"MT5 symbol_select failed for {symbol}: {mt5.last_error()}")
        rates = mt5.copy_rates_from_pos(symbol, mt5_timeframe(), 0, count)
        if rates is None or len(rates) == 0:
            raise RuntimeError(f"MT5 history unavailable for {symbol}: {mt5.last_error()}")
        rows = [
            {"time": int(item["time"]), "close": float(item["close"]), "source": f"mt5_history:{symbol}"}
            for item in rates
        ]
        rows.sort(key=lambda item: item["time"])
        if CONFIG.get("mt5", {}).get("update_history_cache", False):
            write_mt5_cached_series(symbol, rows)
        return rows
    finally:
        mt5.shutdown()


def get_mt5_history_symbol(symbol: str, terminal: str, count: int) -> list[dict[str, Any]]:
    if not CONFIG.get("mt5", {}).get("use_live_history", False):
        cached = read_mt5_cached_series(symbol)
        if cached:
            return cached[-count:]
    try:
        return fetch_mt5_history_symbol(symbol, terminal, count)
    except Exception:
        cached = read_mt5_cached_series(symbol)
        if cached:
            return cached[-count:]
        raise


def now_local() -> datetime:
    return datetime.now().astimezone()


def json_default(value: Any) -> str:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return str(value)


def parse_bool(value: Any) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}


def as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def round_price(value: float | None, digits: int = 4) -> float | None:
    if value is None:
        return None
    return round(float(value), digits)


def parse_timestamp(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc)
    text = str(value).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def lag_minutes(snapshot_time_utc: datetime, updated_at: Any) -> float | None:
    updated_time = parse_timestamp(updated_at)
    if updated_time is None:
        return None
    return round(max(0.0, (snapshot_time_utc - updated_time).total_seconds() / 60), 2)


def contract_expiration_datetime(contract: dict[str, Any]) -> datetime:
    expiration_time = as_float(contract.get("expiration_time"))
    if expiration_time is not None and expiration_time > 0:
        return datetime.fromtimestamp(int(expiration_time), tz=timezone.utc)
    expiration = str(contract["expiration"])
    if "T" in expiration:
        parsed = parse_timestamp(expiration)
        if parsed is not None:
            return parsed
    return datetime.fromisoformat(expiration).replace(tzinfo=timezone.utc)


def contract_expiration_date(contract: dict[str, Any]) -> str:
    return contract_expiration_datetime(contract).date().isoformat()


def contract_days_to_expiration(contract: dict[str, Any], base: datetime | date | None = None) -> float:
    base_value = base or now_local()
    expiration_dt = contract_expiration_datetime(contract)
    if isinstance(base_value, datetime):
        if base_value.tzinfo is None:
            base_dt = base_value.replace(tzinfo=timezone.utc)
        else:
            base_dt = base_value.astimezone(timezone.utc)
        return round(max(0.0, (expiration_dt - base_dt).total_seconds() / 86400), 4)
    expiration_day = expiration_dt.date()
    return float(max(0, (expiration_day - base_value).days))


def fair_spread_for_dte(dte: float) -> float:
    settings = CONFIG["fair_value"]
    fair = settings["slope_per_day"] * dte + settings["intercept"]
    if settings.get("clamp_non_negative", False):
        fair = max(0.0, fair)
    return round(fair, 4)


def carry_model_for_calendar() -> dict[str, Any]:
    try:
        model = build_carry_inputs().get("model") or {}
    except Exception:  # noqa: BLE001
        model = {}
    return dict(CONFIG.get("fair_value_cost_of_carry", {})) | dict(model)


def carry_risk_free_rate_for_dte(model: dict[str, Any], dte: float | None) -> float:
    fallback = as_float(model.get("risk_free_rate")) or 0.0
    numeric_dte = as_float(dte)
    curve: list[dict[str, float]] = []
    for point in model.get("risk_free_curve") or []:
        days = as_float(point.get("days")) if isinstance(point, dict) else None
        rate = as_float(point.get("rate")) if isinstance(point, dict) else None
        if days is not None and rate is not None:
            curve.append({"days": days, "rate": rate})
    curve.sort(key=lambda point: point["days"])

    if numeric_dte is None or not curve:
        return fallback
    if numeric_dte <= curve[0]["days"]:
        return curve[0]["rate"]
    if numeric_dte >= curve[-1]["days"]:
        return curve[-1]["rate"]
    for index in range(1, len(curve)):
        left = curve[index - 1]
        right = curve[index]
        if numeric_dte <= right["days"]:
            span = right["days"] - left["days"]
            if span <= 0:
                return right["rate"]
            weight = (numeric_dte - left["days"]) / span
            return left["rate"] + (right["rate"] - left["rate"]) * weight
    return fallback


def carry_net_rate_for_dte(model: dict[str, Any], dte: float | None) -> float:
    return (
        carry_risk_free_rate_for_dte(model, dte)
        + (as_float(model.get("storage_rate")) or 0.0)
        + (as_float(model.get("insurance_rate")) or 0.0)
        - (as_float(model.get("lease_rate")) or 0.0)
        - (as_float(model.get("convenience_yield")) or 0.0)
    )


def carry_fair_spread_for_dte(model: dict[str, Any], dte: float | None, spot_price: float | None) -> float | None:
    numeric_dte = as_float(dte)
    spot = as_float(spot_price)
    day_count = as_float(model.get("day_count")) or 365.0
    if numeric_dte is None or spot is None or day_count <= 0:
        return None
    years = numeric_dte / day_count
    net_rate = carry_net_rate_for_dte(model, numeric_dte)
    if model.get("compounding") == "simple":
        fair = spot * net_rate * years
    else:
        fair = spot * (math.exp(net_rate * years) - 1)
    if model.get("clamp_non_negative", False):
        fair = max(0.0, fair)
    return fair


def calendar_carry_fair_spread(
    model: dict[str, Any],
    far_dte: float | None,
    near_dte: float | None,
    spot_price: float | None,
) -> float | None:
    far_fair = carry_fair_spread_for_dte(model, far_dte, spot_price)
    near_fair = carry_fair_spread_for_dte(model, near_dte, spot_price)
    if far_fair is None or near_fair is None:
        return None
    return far_fair - near_fair


def spot_label() -> str:
    return str(CONFIG.get("spot", {}).get("label") or CONFIG.get("spot", {}).get("code") or "Spot")


def spot_mt5_symbol() -> str:
    return str(CONFIG.get("spot", {}).get("mt5_symbol") or "APX.AUP100")


def spot_mt5_terminal() -> str:
    return str(CONFIG.get("spot", {}).get("mt5_terminal") or "mts")


def trading_cost_config() -> dict[str, Any]:
    defaults = {
        "spot_swap_rate": 0.03,
        "spot_commission_per_oz_per_side": 0,
        "futures_commission_per_oz_per_side": 0,
        "spot_legs": 2,
        "futures_legs": 2,
        "contract_size_oz": 100,
        "spot_margin": 10000,
        "futures_margin": 10000,
        "percent_basis": "value",
        "day_count": 365,
        "unit": "USD/oz",
    }
    return defaults | dict(CONFIG.get("trading_costs", {}))


def update_trading_cost_config(payload: dict[str, Any]) -> dict[str, Any]:
    numeric_fields = {
        "spot_swap_rate",
        "spot_commission_per_oz_per_side",
        "futures_commission_per_oz_per_side",
        "spot_legs",
        "futures_legs",
        "contract_size_oz",
        "spot_margin",
        "futures_margin",
        "day_count",
    }
    string_fields = {"unit"}
    next_config = load_config()
    trading_costs = dict(next_config.get("trading_costs", {}))
    for field in numeric_fields:
        if field not in payload:
            continue
        value = payload.get(field)
        if value is None or value == "":
            continue
        try:
            trading_costs[field] = float(value)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid trading cost value for {field}") from exc
    for field in string_fields:
        if field in payload and payload.get(field):
            trading_costs[field] = str(payload[field])
    if "percent_basis" in payload:
        percent_basis = str(payload.get("percent_basis") or "value").strip().lower()
        if percent_basis not in {"value", "margin"}:
            raise ValueError("percent_basis must be value or margin")
        trading_costs["percent_basis"] = percent_basis

    next_config["trading_costs"] = trading_costs
    save_config(next_config)
    reload_runtime_config()
    return trading_cost_config()


def update_carry_input_config(payload: dict[str, Any]) -> dict[str, Any]:
    next_config = load_config()
    carry_config = dict(next_config.get("fair_value_cost_of_carry", {}))
    for field in CARRY_RATE_FIELDS:
        mode_field = CARRY_RATE_MODE_FIELDS[field]
        mode = str(payload.get(mode_field) or payload.get(f"{field}_mode") or "").strip().lower()
        if mode:
            if mode not in {"source", "manual"}:
                raise ValueError(f"{mode_field} must be source or manual")
            carry_config[mode_field] = mode

        if field not in payload:
            continue
        value = payload.get(field)
        if value is None or value == "":
            continue
        numeric = as_float(value)
        if numeric is None:
            raise ValueError(f"Invalid carry input value for {field}")
        carry_config[field] = numeric

    next_config["fair_value_cost_of_carry"] = carry_config
    save_config(next_config)
    reload_runtime_config()
    return build_carry_inputs()


def json_safe_scalar(value: Any) -> Any:
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def mt5_symbol_cost_metadata(symbol: str) -> dict[str, Any]:
    if not mt5.symbol_select(symbol, True):
        raise RuntimeError(f"MT5 symbol_select failed for {symbol}: {mt5.last_error()}")
    info = mt5.symbol_info(symbol)
    if info is None:
        raise RuntimeError(f"MT5 symbol_info unavailable for {symbol}: {mt5.last_error()}")
    raw = info._asdict() if hasattr(info, "_asdict") else {}
    result: dict[str, Any] = {"symbol": symbol}
    for field in MT5_COST_METADATA_FIELDS:
        if field in raw:
            result[field] = json_safe_scalar(raw.get(field))
    commission_fields = {
        key: json_safe_scalar(value)
        for key, value in raw.items()
        if "commission" in str(key).lower()
    }
    result["commission_fields"] = commission_fields
    return result


def build_mt5_trading_costs() -> dict[str, Any]:
    config = trading_cost_config()
    payload: dict[str, Any] = {
        "status": "ok",
        "source": "mt5_symbol_info",
        "config": config,
        "spot": None,
        "contracts": {},
        "errors": [],
        "commission_fields_available": False,
    }
    if mt5 is None:
        payload["status"] = "partial"
        payload["source"] = "config_fallback"
        payload["errors"].append("MetaTrader5 package is not installed in this Python runtime")
        return payload

    symbols_by_terminal: dict[str, list[str]] = {}
    spot_symbol = spot_mt5_symbol()
    spot_terminal = spot_mt5_terminal()
    symbols_by_terminal.setdefault(spot_terminal, []).append(spot_symbol)
    for contract in CONFIG.get("contracts", []):
        symbol = str(contract.get("mt5_symbol") or "").strip()
        if symbol:
            symbols_by_terminal.setdefault("mts", []).append(symbol)

    metadata_by_symbol: dict[str, dict[str, Any]] = {}
    for terminal, raw_symbols in symbols_by_terminal.items():
        symbols = list(dict.fromkeys(raw_symbols))
        try:
            initialize_mt5_terminal(terminal)
        except Exception as exc:  # noqa: BLE001
            payload["status"] = "partial"
            payload["errors"].append(f"MT5 {terminal} init failed: {exc}")
            continue
        try:
            for symbol in symbols:
                try:
                    metadata_by_symbol[symbol] = mt5_symbol_cost_metadata(symbol)
                except Exception as exc:  # noqa: BLE001
                    payload["status"] = "partial"
                    metadata_by_symbol[symbol] = {"symbol": symbol, "error": str(exc)}
                    payload["errors"].append(f"{terminal}:{symbol}: {exc}")
        finally:
            mt5.shutdown()

    payload["spot"] = metadata_by_symbol.get(spot_symbol, {"symbol": spot_symbol, "error": "metadata unavailable"})
    for contract in CONFIG.get("contracts", []):
        code = str(contract.get("code") or "")
        symbol = str(contract.get("mt5_symbol") or "")
        if code:
            payload["contracts"][code] = metadata_by_symbol.get(
                symbol,
                {"symbol": symbol, "error": "metadata unavailable"},
            )

    items = [payload["spot"], *payload["contracts"].values()]
    payload["commission_fields_available"] = any(
        bool(item.get("commission_fields")) for item in items if isinstance(item, dict)
    )
    if not payload["commission_fields_available"]:
        payload["errors"].append("MT5 symbol_info did not expose commission fields; using config commission values")
    return payload


def attach_quality(snapshot: dict[str, Any], snapshot_time_utc: datetime) -> dict[str, Any]:
    freshness = CONFIG.get("freshness", {})
    stale_after = float(freshness.get("stale_after_minutes", 30))
    warning_after = float(freshness.get("warning_after_minutes", 15))
    stale_items: list[str] = []
    warning_items: list[str] = []

    spot_lag = lag_minutes(snapshot_time_utc, snapshot["spot"].get("updated_at"))
    snapshot["spot"]["lag_minutes"] = spot_lag
    if spot_lag is None:
        warning_items.append(f"{spot_label()} source timestamp unavailable")
    elif spot_lag > stale_after:
        stale_items.append(f"{spot_label()} lag {spot_lag:.1f}m")
    elif spot_lag > warning_after:
        warning_items.append(f"{spot_label()} lag {spot_lag:.1f}m")

    for contract in snapshot["contracts"]:
        item_lag = lag_minutes(snapshot_time_utc, contract.get("updated_at"))
        contract["lag_minutes"] = item_lag
        if item_lag is None:
            warning_items.append(f"{contract['code']} source timestamp unavailable")
        elif item_lag > stale_after:
            stale_items.append(f"{contract['code']} lag {item_lag:.1f}m")
        elif item_lag > warning_after:
            warning_items.append(f"{contract['code']} lag {item_lag:.1f}m")

    snapshot["quality"] = {
        "stale_after_minutes": stale_after,
        "warning_after_minutes": warning_after,
        "stale_items": stale_items,
        "warning_items": warning_items,
        "source_note": (
            "MT5 source uses broker ticks/history and broker expiration_time."
            if is_mt5_provider()
            else "Free sources are latest-available/delayed; use licensed CME/broker data for exchange real-time."
        ),
    }
    if stale_items and snapshot["status"] != "error":
        snapshot["status"] = "stale"
    elif warning_items and snapshot["status"] == "ok":
        snapshot["status"] = "partial"
    return snapshot


def contract_pairs() -> list[dict[str, Any]]:
    contracts = sorted(CONFIG["contracts"], key=lambda item: item["expiration"])
    pairs: list[dict[str, Any]] = []
    for near_index, near in enumerate(contracts):
        for far in contracts[near_index + 1 :]:
            pairs.append(
                {
                    "near": near["code"],
                    "far": far["code"],
                    "code": f"{far['code']}_minus_{near['code']}",
                    "label": f"{far['code']} - {near['code']}",
                }
            )
    return pairs


def workbook_headers() -> list[str]:
    headers = [
        "timestamp_local",
        "timestamp_utc",
        "spot_price",
        "spot_source",
        "spot_updated_at",
        "spot_lag_minutes",
        "status",
        "note",
    ]
    for contract in CONFIG["contracts"]:
        code = contract["code"]
        headers.extend(
            [
                f"{code}_price",
                f"{code}_source",
                f"{code}_updated_at",
                f"{code}_lag_minutes",
                f"{code}_volume",
                f"{code}_dte",
                f"{code}_spread",
                f"{code}_fair_spread",
                f"{code}_fair_price",
                f"{code}_edge",
            ]
        )
    for pair in contract_pairs():
        code = pair["code"]
        headers.extend(
            [
                f"{code}_actual",
                f"{code}_fair",
                f"{code}_edge",
            ]
        )
    return headers


def style_header(sheet) -> None:
    header_fill = PatternFill("solid", fgColor="172033")
    header_font = Font(color="FFFFFF", bold=True)
    for cell in sheet[1]:
        cell.fill = header_fill
        cell.font = header_font
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions


def autosize_columns(sheet, max_width: int = 24) -> None:
    for column_cells in sheet.columns:
        width = 10
        for cell in column_cells:
            if cell.value is not None:
                width = max(width, min(max_width, len(str(cell.value)) + 2))
        sheet.column_dimensions[get_column_letter(column_cells[0].column)].width = width


def sort_tick_sheet(sheet, headers: list[str]) -> None:
    if sheet.max_row <= 2 or "timestamp_utc" not in headers:
        return
    timestamp_index = headers.index("timestamp_utc")
    rows = list(sheet.iter_rows(min_row=2, values_only=True))
    rows.sort(key=lambda row: str(row[timestamp_index] or ""))
    sheet.delete_rows(2, sheet.max_row - 1)
    for row in rows:
        sheet.append(row)


def write_config_sheet(workbook) -> None:
    if "config" in workbook.sheetnames:
        del workbook["config"]
    sheet = workbook.create_sheet("config")
    sheet.append(["section", "key", "value"])
    for section in ["fair_value", "fair_value_market_fit", "fair_value_cost_of_carry"]:
        fair = CONFIG.get(section)
        if not isinstance(fair, dict):
            continue
        for key, value in fair.items():
            sheet.append([section, key, value])
    for contract in CONFIG["contracts"]:
        for key in ["code", "label", "yahoo_symbol", "mt5_symbol", "expiration", "expiration_time"]:
            if key in contract:
                sheet.append([contract["code"], key, contract[key]])
    sheet.append(["spot", "primary_source", CONFIG["spot"]["primary_source"]])
    sheet.append(["spot", "fallback_source", CONFIG["spot"]["fallback_source"]])
    style_header(sheet)
    autosize_columns(sheet)


@data_file_locked
def ensure_workbook() -> None:
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    headers = workbook_headers()

    if DATA_FILE.exists():
        workbook = load_workbook(DATA_FILE)
        if "ticks" not in workbook.sheetnames:
            sheet = workbook.create_sheet("ticks", 0)
            sheet.append(headers)
        else:
            sheet = workbook["ticks"]
            if sheet.max_row < 1:
                sheet.append(headers)
            existing_headers = [cell.value for cell in sheet[1]]
            missing = [header for header in headers if header not in existing_headers]
            if missing:
                for header in missing:
                    sheet.cell(row=1, column=sheet.max_column + 1, value=header)
        style_header(sheet)
        write_config_sheet(workbook)
        save_workbook(workbook)
        return

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "ticks"
    sheet.append(headers)
    style_header(sheet)
    write_config_sheet(workbook)
    save_workbook(workbook)


def fetch_yahoo_future(symbol: str) -> dict[str, Any]:
    safe_symbol = quote(symbol, safe="")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{safe_symbol}?range=1d&interval=1m"
    response = requests.get(url, headers=REQUEST_HEADERS, timeout=HTTP_TIMEOUT)
    response.raise_for_status()
    payload = response.json()
    error = payload.get("chart", {}).get("error")
    if error:
        raise RuntimeError(f"Yahoo chart error for {symbol}: {error}")
    result = payload["chart"]["result"][0]
    meta = result.get("meta", {})
    quote_data = result.get("indicators", {}).get("quote", [{}])[0]
    closes = quote_data.get("close") or []
    volumes = quote_data.get("volume") or []
    last_close = next((value for value in reversed(closes) if value is not None), None)
    price = as_float(meta.get("regularMarketPrice")) or as_float(last_close)
    if price is None:
        raise RuntimeError(f"No futures price returned for {symbol}")
    regular_time = meta.get("regularMarketTime")
    updated_at = None
    if regular_time:
        updated_at = datetime.fromtimestamp(int(regular_time), tz=timezone.utc).isoformat()
    return {
        "price": round_price(price),
        "source": "yahoo_chart",
        "updated_at": updated_at,
        "volume": sum(value or 0 for value in volumes),
    }


def fetch_yahoo_history(
    symbol: str,
    range_value: str = "5d",
    interval: str = "5m",
    traded_only: bool = False,
) -> dict[int, dict[str, Any]]:
    safe_symbol = quote(symbol, safe="")
    if interval == "1d" and range_value.endswith("d") and range_value[:-1].isdigit():
        days = int(range_value[:-1])
        end = datetime.now(timezone.utc)
        start = end - timedelta(days=days)
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{safe_symbol}"
            f"?period1={int(start.timestamp())}&period2={int(end.timestamp())}&interval=1d"
        )
    else:
        url = (
            f"https://query1.finance.yahoo.com/v8/finance/chart/{safe_symbol}"
            f"?range={quote(range_value)}&interval={quote(interval)}"
        )
    response = requests.get(url, headers=REQUEST_HEADERS, timeout=HTTP_TIMEOUT)
    response.raise_for_status()
    payload = response.json()
    error = payload.get("chart", {}).get("error")
    if error:
        raise RuntimeError(f"Yahoo history error for {symbol}: {error}")
    result = payload["chart"]["result"][0]
    timestamps = result.get("timestamp") or []
    quote_data = result.get("indicators", {}).get("quote", [{}])[0]
    closes = quote_data.get("close") or []
    volumes = quote_data.get("volume") or []
    history: dict[int, dict[str, Any]] = {}
    for index, raw_ts in enumerate(timestamps):
        close = as_float(closes[index] if index < len(closes) else None)
        if close is None:
            continue
        volume = volumes[index] if index < len(volumes) else None
        if traded_only and (volume is None or volume <= 0):
            continue
        history[int(raw_ts)] = {
            "price": round_price(close),
            "volume": volume,
        }
    if not history:
        raise RuntimeError(f"No historical prices returned for {symbol}")
    return history


def fetch_spot_gold() -> dict[str, Any]:
    raise RuntimeError(f"Non-MT5 spot source disabled. Use MT5 {spot_mt5_terminal()}:{spot_mt5_symbol()}.")


def fetch_mt5_spot() -> dict[str, Any]:
    symbol = spot_mt5_symbol()
    terminal = spot_mt5_terminal()
    initialize_mt5_terminal(terminal)
    try:
        return mt5_tick_to_price(symbol, prefer_last=False) | {"source": f"mt5_{terminal}:{symbol}"}
    finally:
        mt5.shutdown()


def fetch_mt5_futures(contracts: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    initialize_mt5_terminal("mts")
    try:
        fetched: dict[str, dict[str, Any]] = {}
        for contract in contracts:
            code = contract["code"]
            symbol = contract.get("mt5_symbol")
            if not symbol:
                raise RuntimeError(f"{code} has no mt5_symbol in config")
            item = mt5_tick_to_price(str(symbol), prefer_last=True)
            info = mt5.symbol_info(str(symbol))
            expiration_time = as_float(getattr(info, "expiration_time", None)) if info is not None else None
            if expiration_time is not None and expiration_time > 0:
                item["expiration_time"] = int(expiration_time)
            item["source"] = f"mt5_mts:{symbol}"
            fetched[code] = item
        return fetched
    finally:
        mt5.shutdown()


@data_file_locked
def last_known_values() -> dict[str, float]:
    if not DATA_FILE.exists():
        return {}
    try:
        workbook = load_workbook(DATA_FILE, data_only=True, read_only=True)
        sheet = workbook["ticks"]
        if sheet.max_row < 2:
            return {}
        headers = [cell.value for cell in sheet[1]]
        values = [cell.value for cell in sheet[sheet.max_row]]
        row = dict(zip(headers, values))
        known: dict[str, float] = {}
        spot = as_float(row.get("spot_price"))
        if spot is not None:
            known["spot_price"] = spot
        for contract in CONFIG["contracts"]:
            price = as_float(row.get(f"{contract['code']}_price"))
            if price is not None:
                known[contract["code"]] = price
        return known
    except Exception:
        return {}


def build_snapshot(overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    overrides = overrides or {}
    errors: list[str] = []
    stamp_local = now_local()
    stamp_utc = datetime.now(timezone.utc)
    manual_prices = overrides.get("prices") or {}
    note = overrides.get("note") or ""
    known = last_known_values()

    provider = CONFIG.get("data_source", {}).get("provider", "yahoo")
    spot_override = as_float(overrides.get("spot_price"))
    if spot_override is not None:
        spot = {
            "price": round_price(spot_override),
            "source": "manual",
            "updated_at": stamp_local.isoformat(),
        }
    else:
        try:
            spot = fetch_mt5_spot() if provider == "mt5" else fetch_spot_gold()
        except Exception as exc:  # noqa: BLE001
            fallback = known.get("spot_price")
            if fallback is None:
                spot = {"price": None, "source": "unavailable", "updated_at": None}
            else:
                spot = {
                    "price": round_price(fallback),
                    "source": "last_excel",
                    "updated_at": stamp_local.isoformat(),
                }
            errors.append(str(exc))

    contracts: list[dict[str, Any]] = []
    mt5_futures: dict[str, dict[str, Any]] = {}
    missing_manual_futures = [
        contract for contract in CONFIG["contracts"] if as_float(manual_prices.get(contract["code"])) is None
    ]
    if provider == "mt5" and missing_manual_futures:
        try:
            mt5_futures = fetch_mt5_futures(missing_manual_futures)
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc))

    carry_model = carry_model_for_calendar()
    for contract in CONFIG["contracts"]:
        code = contract["code"]
        manual_price = as_float(manual_prices.get(code))
        if manual_price is not None:
            fetched = {
                "price": round_price(manual_price),
                "source": "manual",
                "updated_at": stamp_local.isoformat(),
                "volume": None,
            }
        elif provider == "mt5":
            fetched = mt5_futures.get(code)
            if fetched is None:
                fallback = known.get(code)
                if fallback is None:
                    fetched = {
                        "price": None,
                        "source": "unavailable",
                        "updated_at": None,
                        "volume": None,
                    }
                else:
                    fetched = {
                        "price": round_price(fallback),
                        "source": "last_excel",
                        "updated_at": stamp_local.isoformat(),
                        "volume": None,
                    }
        else:
            try:
                fetched = fetch_yahoo_future(contract["yahoo_symbol"])
            except Exception as exc:  # noqa: BLE001
                fallback = known.get(code)
                if fallback is None:
                    fetched = {
                        "price": None,
                        "source": "unavailable",
                        "updated_at": None,
                        "volume": None,
                    }
                else:
                    fetched = {
                        "price": round_price(fallback),
                        "source": "last_excel",
                        "updated_at": stamp_local.isoformat(),
                        "volume": None,
                    }
                errors.append(f"{code}: {exc}")

        contract_for_dte = {**contract}
        if fetched.get("expiration_time"):
            contract_for_dte["expiration_time"] = fetched["expiration_time"]
        dte = contract_days_to_expiration(contract_for_dte, stamp_utc)
        price = fetched["price"]
        spot_price = spot["price"]
        fair_spread = carry_fair_spread_for_dte(carry_model, dte, spot_price)
        if fair_spread is None:
            fair_spread = fair_spread_for_dte(dte)
        fair_spread = round_price(fair_spread)
        spread = price - spot_price if price is not None and spot_price is not None else None
        fair_price = spot_price + fair_spread if spot_price is not None else None
        edge = spread - fair_spread if spread is not None else None
        contracts.append(
            {
                "code": code,
                "label": contract["label"],
                "yahoo_symbol": contract["yahoo_symbol"],
                "mt5_symbol": contract.get("mt5_symbol"),
                "expiration": contract_expiration_date(contract_for_dte),
                "color": contract["color"],
                "price": round_price(price),
                "source": fetched["source"],
                "updated_at": fetched["updated_at"],
                "volume": fetched.get("volume"),
                "dte": dte,
                "spread": round_price(spread),
                "fair_spread": fair_spread,
                "fair_price": round_price(fair_price),
                "edge": round_price(edge),
            }
        )

    by_code = {contract["code"]: contract for contract in contracts}
    pairs: list[dict[str, Any]] = []
    for pair in contract_pairs():
        far = by_code[pair["far"]]
        near = by_code[pair["near"]]
        actual = None
        if far["price"] is not None and near["price"] is not None:
            actual = far["price"] - near["price"]
        fair = calendar_carry_fair_spread(
            carry_model,
            far.get("dte"),
            near.get("dte"),
            spot.get("price"),
        )
        if fair is None:
            fair = far["fair_spread"] - near["fair_spread"]
        edge = actual - fair if actual is not None else None
        pairs.append(
            {
                **pair,
                "actual_spread": round_price(actual),
                "fair_spread": round_price(fair),
                "edge": round_price(edge),
            }
        )

    status = "ok" if not errors else "partial"
    if any(item["price"] is None for item in contracts) or spot["price"] is None:
        status = "error"
    snapshot = {
        "app_name": CONFIG["app_name"],
        "timestamp_local": stamp_local.isoformat(timespec="seconds"),
        "timestamp_utc": stamp_utc.isoformat(timespec="seconds"),
        "status": status,
        "note": note,
        "spot": spot,
        "contracts": contracts,
        "pairs": pairs,
        "errors": errors,
        "workbook": str(DATA_FILE),
        "fair_value": CONFIG["fair_value"],
    }
    return attach_quality(snapshot, stamp_utc)


def build_snapshot_from_prices(
    stamp_utc: datetime,
    spot: dict[str, Any],
    futures_prices: dict[str, dict[str, Any]],
    note: str,
    errors: list[str] | None = None,
) -> dict[str, Any]:
    stamp_local = stamp_utc.astimezone()
    contracts: list[dict[str, Any]] = []
    carry_model = carry_model_for_calendar()
    for contract in CONFIG["contracts"]:
        code = contract["code"]
        fetched = futures_prices.get(code, {})
        price = as_float(fetched.get("price"))
        spot_price = as_float(spot.get("price"))
        contract_for_dte = {**contract}
        if fetched.get("expiration_time"):
            contract_for_dte["expiration_time"] = fetched["expiration_time"]
        dte = contract_days_to_expiration(contract_for_dte, stamp_utc)
        spread = price - spot_price if price is not None and spot_price is not None else None
        fair_spread = carry_fair_spread_for_dte(carry_model, dte, spot_price)
        if fair_spread is None:
            fair_spread = fair_spread_for_dte(dte)
        fair_spread = round_price(fair_spread)
        fair_price = spot_price + fair_spread if spot_price is not None else None
        edge = spread - fair_spread if spread is not None else None
        contracts.append(
            {
                "code": code,
                "label": contract["label"],
                "yahoo_symbol": contract["yahoo_symbol"],
                "mt5_symbol": contract.get("mt5_symbol"),
                "expiration": contract_expiration_date(contract_for_dte),
                "color": contract["color"],
                "price": round_price(price),
                "source": fetched.get("source"),
                "updated_at": fetched.get("updated_at"),
                "volume": fetched.get("volume"),
                "dte": dte,
                "spread": round_price(spread),
                "fair_spread": fair_spread,
                "fair_price": round_price(fair_price),
                "edge": round_price(edge),
            }
        )

    by_code = {contract["code"]: contract for contract in contracts}
    pairs: list[dict[str, Any]] = []
    for pair in contract_pairs():
        far = by_code[pair["far"]]
        near = by_code[pair["near"]]
        actual = None
        if far["price"] is not None and near["price"] is not None:
            actual = far["price"] - near["price"]
        fair = calendar_carry_fair_spread(
            carry_model,
            far.get("dte"),
            near.get("dte"),
            spot.get("price"),
        )
        if fair is None:
            fair = far["fair_spread"] - near["fair_spread"]
        edge = actual - fair if actual is not None else None
        pairs.append(
            {
                **pair,
                "actual_spread": round_price(actual),
                "fair_spread": round_price(fair),
                "edge": round_price(edge),
            }
        )

    actual_errors = errors or []
    status = "ok" if not actual_errors else "partial"
    if any(item["price"] is None for item in contracts) or spot.get("price") is None:
        status = "partial"

    snapshot = {
        "app_name": CONFIG["app_name"],
        "timestamp_local": stamp_local.isoformat(timespec="seconds"),
        "timestamp_utc": stamp_utc.isoformat(timespec="seconds"),
        "status": status,
        "note": note,
        "spot": spot,
        "contracts": contracts,
        "pairs": pairs,
        "errors": actual_errors,
        "workbook": str(DATA_FILE),
        "fair_value": CONFIG["fair_value"],
    }
    return attach_quality(snapshot, stamp_utc)


def build_yahoo_backfill_snapshots(
    range_value: str = "5d",
    interval: str = "5m",
    traded_only: bool = False,
) -> list[dict[str, Any]]:
    spot_now = fetch_spot_gold()
    spot_price_now = as_float(spot_now.get("price"))
    if spot_price_now is None:
        raise RuntimeError("Cannot backfill without a current spot anchor")

    front_history = fetch_yahoo_history(
        "GC=F",
        range_value=range_value,
        interval=interval,
        traded_only=traded_only,
    )
    latest_front = next((item["price"] for _, item in sorted(front_history.items(), reverse=True)), None)
    if latest_front is None:
        raise RuntimeError("Cannot backfill without a front gold futures proxy")

    histories: dict[str, dict[int, dict[str, Any]]] = {}
    for contract in CONFIG["contracts"]:
        histories[contract["code"]] = fetch_yahoo_history(
            contract["yahoo_symbol"],
            range_value=range_value,
            interval=interval,
            traded_only=traded_only,
        )

    timestamps = sorted(set(front_history.keys()).union(*(history.keys() for history in histories.values())))
    snapshots: list[dict[str, Any]] = []
    for raw_ts in timestamps:
        front_bar = front_history.get(raw_ts)
        if not front_bar:
            continue
        stamp_utc = datetime.fromtimestamp(raw_ts, tz=timezone.utc)
        spot_proxy = spot_price_now + (front_bar["price"] - latest_front)
        spot = {
            "price": round_price(spot_proxy),
            "source": f"proxy_gc_f_anchor_{spot_now['source']}",
            "updated_at": stamp_utc.isoformat(timespec="seconds"),
        }
        futures_prices: dict[str, dict[str, Any]] = {}
        for contract in CONFIG["contracts"]:
            code = contract["code"]
            bar = histories[code].get(raw_ts)
            if not bar:
                continue
            futures_prices[code] = {
                "price": bar["price"],
                "source": "yahoo_backfill",
                "updated_at": stamp_utc.isoformat(timespec="seconds"),
                "volume": bar.get("volume"),
            }
        if futures_prices:
            snapshots.append(
                build_snapshot_from_prices(
                    stamp_utc=stamp_utc,
                    spot=spot,
                    futures_prices=futures_prices,
                    note=f"backfill_{range_value}_{interval}_traded" if traded_only else f"backfill_{range_value}_{interval}",
                    errors=["Spot intraday history uses GC=F anchored proxy"],
                )
            )
    return snapshots


def load_mt5_cached_meta() -> dict[str, Any]:
    path = mt5_history_cache_dir() / "meta.json"
    if not path.exists():
        return {}
    with path.open("r", encoding="utf-8") as file:
        return json.load(file)


def contract_expiration_time_for_history(contract: dict[str, Any], meta: dict[str, Any]) -> int:
    symbol = str(contract.get("mt5_symbol") or "")
    meta_expiration = as_float(meta.get(symbol, {}).get("expiration_time"))
    if meta_expiration is not None and meta_expiration > 0:
        return int(meta_expiration)
    config_expiration = as_float(contract.get("expiration_time"))
    if config_expiration is not None and config_expiration > 0:
        return int(config_expiration)
    return int(contract_expiration_datetime(contract).timestamp())


def file_cache_stat(path: Path) -> tuple[str, int | None, int | None]:
    if not path.exists():
        return (str(path), None, None)
    stat = path.stat()
    return (str(path), stat.st_mtime_ns, stat.st_size)


def mt5_dte_analysis_cache_key(spot_symbol: str) -> tuple[Any, ...]:
    cache_dir = mt5_history_cache_dir()
    symbols = [spot_symbol] + [str(contract.get("mt5_symbol") or "") for contract in CONFIG["contracts"]]
    config_key = tuple(
        (
            contract.get("code"),
            contract.get("mt5_symbol"),
            contract.get("expiration_time"),
            contract.get("expiration"),
            contract.get("color"),
        )
        for contract in CONFIG["contracts"]
    )
    file_key = tuple(file_cache_stat(cache_dir / f"{symbol}.csv") for symbol in symbols if symbol)
    return (mt5_timeframe_name(), config_key, file_cache_stat(cache_dir / "meta.json"), file_key)


def mt5_history_source(prefix: str, row: dict[str, Any], symbol: str) -> str:
    source = str(row.get("source") or "")
    source_kind = "cache" if "cache" in source else "history"
    timeframe = mt5_timeframe_name().lower()
    return f"mt5_{timeframe}_{source_kind}_{prefix}:{symbol}"


def is_near_mt5_session_gap(common_times: list[int], index: int, t: int, offset: int) -> bool:
    timeframe_seconds = mt5_timeframe_seconds()
    max_continuous_gap = max(900, timeframe_seconds * 3)
    if index > 0 and (t - common_times[index - 1]) > max_continuous_gap:
        return True
    if index < len(common_times) - 1 and (common_times[index + 1] - t) > max_continuous_gap:
        return True
    if timeframe_seconds <= 900:
        cmx_time = datetime.fromtimestamp(t, tz=timezone.utc)
        if (cmx_time.hour == 23 and cmx_time.minute == 45) or (cmx_time.hour == 0 and cmx_time.minute in {0, 15}):
            return True
        spot_time = datetime.fromtimestamp(t + offset, tz=timezone.utc)
        if (spot_time.hour == 23 and spot_time.minute == 45) or (spot_time.hour == 0 and spot_time.minute in {0, 15}):
            return True
    return False


def mt5_history_alignment_offset(latest_spot_time: int, latest_futures_time: int, spot_terminal: str) -> int:
    if spot_terminal == "mts":
        return 0
    return int(round((latest_spot_time - latest_futures_time) / 3600) * 3600)


def build_mt5_backfill_snapshots() -> list[dict[str, Any]]:
    count = int(CONFIG.get("mt5", {}).get("history_bars", 50000))
    spot_symbol = spot_mt5_symbol()
    spot_terminal = spot_mt5_terminal()
    spot_history = get_mt5_history_symbol(spot_symbol, spot_terminal, count)
    if not spot_history:
        raise RuntimeError(f"No MT5 history for {spot_symbol}")

    meta = load_mt5_cached_meta()
    latest_t_spot = max(int(row["time"]) for row in spot_history)
    rows_by_time: dict[int, dict[str, Any]] = {}

    for contract in CONFIG["contracts"]:
        code = contract["code"]
        symbol = str(contract.get("mt5_symbol") or "")
        if not symbol:
            continue
        cmx_history = get_mt5_history_symbol(symbol, "mts", count)
        if not cmx_history:
            continue
        expiration_time = contract_expiration_time_for_history(contract, meta)
        latest_t_cmx = max(int(row["time"]) for row in cmx_history)
        offset = mt5_history_alignment_offset(latest_t_spot, latest_t_cmx, spot_terminal)
        map_spot = {int(row["time"]) - offset: row for row in spot_history}
        map_cmx = {int(row["time"]): row for row in cmx_history}
        common_times = sorted(set(map_spot) & set(map_cmx))

        for index, t in enumerate(common_times):
            if is_near_mt5_session_gap(common_times, index, t, offset):
                continue
            dte = (expiration_time - t) / 86400
            if dte < 0:
                continue
            if "Q6" in symbol and 145 <= dte <= 155:
                continue
            spot_row = map_spot[t]
            cmx_row = map_cmx[t]
            bucket = rows_by_time.setdefault(t, {"spot": None, "futures": {}})
            bucket["spot"] = {
                "price": round_price(spot_row["close"]),
                "source": mt5_history_source(spot_terminal, spot_row, spot_symbol),
                "updated_at": datetime.fromtimestamp(t + offset, tz=timezone.utc).isoformat(),
            }
            bucket["futures"][code] = {
                "price": round_price(cmx_row["close"]),
                "source": mt5_history_source("mts", cmx_row, symbol),
                "updated_at": datetime.fromtimestamp(t, tz=timezone.utc).isoformat(),
                "volume": None,
                "expiration_time": expiration_time,
            }

    snapshots: list[dict[str, Any]] = []
    for raw_ts in sorted(rows_by_time):
        item = rows_by_time[raw_ts]
        spot = item.get("spot")
        futures = item.get("futures") or {}
        if not spot or not futures:
            continue
        stamp_utc = datetime.fromtimestamp(raw_ts, tz=timezone.utc)
        snapshots.append(
            build_snapshot_from_prices(
                stamp_utc=stamp_utc,
                spot=spot,
                futures_prices=futures,
                note=mt5_backfill_note(),
                errors=[],
            )
        )
    return snapshots


def build_mt5_dte_analysis() -> dict[str, Any]:
    spot_symbol = spot_mt5_symbol()
    spot_terminal = spot_mt5_terminal()
    cache_key = mt5_dte_analysis_cache_key(spot_symbol)
    with MT5_DTE_ANALYSIS_CACHE_LOCK:
        if (
            MT5_DTE_ANALYSIS_CACHE.get("key") == cache_key
            and MT5_DTE_ANALYSIS_CACHE.get("payload") is not None
        ):
            return MT5_DTE_ANALYSIS_CACHE["payload"]

    spot_history = read_mt5_cached_series(spot_symbol)
    if not spot_history:
        raise RuntimeError(f"{spot_symbol} MT5 cache is missing. Run Sync {mt5_timeframe_name()} first.")

    meta = load_mt5_cached_meta()
    latest_t_spot = max(int(row["time"]) for row in spot_history)
    traces: list[dict[str, Any]] = []
    all_x: list[float] = []
    all_y: list[float] = []

    for contract in sorted(CONFIG["contracts"], key=lambda item: contract_expiration_time_for_history(item, meta)):
        code = contract["code"]
        symbol = str(contract.get("mt5_symbol") or "")
        if not symbol:
            continue
        cmx_history = read_mt5_cached_series(symbol)
        if not cmx_history:
            continue

        expiration_time = contract_expiration_time_for_history(contract, meta)
        latest_t_cmx = max(int(row["time"]) for row in cmx_history)
        offset = mt5_history_alignment_offset(latest_t_spot, latest_t_cmx, spot_terminal)
        map_spot = {int(row["time"]) - offset: row for row in spot_history}
        map_cmx = {int(row["time"]): row for row in cmx_history}
        common_times = sorted(set(map_spot) & set(map_cmx))

        points: list[dict[str, Any]] = []
        for index, t in enumerate(common_times):
            if is_near_mt5_session_gap(common_times, index, t, offset):
                continue
            dte = (expiration_time - t) / 86400
            if dte < 0:
                continue
            if "Q6" in symbol and 145 <= dte <= 155:
                continue
            spread = float(map_cmx[t]["close"]) - float(map_spot[t]["close"])
            x = round(dte, 3)
            y = round(spread, 2)
            points.append(
                {
                    "x": x,
                    "y": y,
                    "timestamp_utc": datetime.fromtimestamp(t, tz=timezone.utc).isoformat(),
                }
            )
            all_x.append(x)
            all_y.append(y)

        if points:
            points.sort(key=lambda point: point["x"], reverse=True)
            traces.append(
                {
                    "code": code,
                    "symbol": symbol,
                    "label": symbol,
                    "color": contract["color"],
                    "points": points,
                    "expiration_time": expiration_time,
                    "expiration": datetime.fromtimestamp(expiration_time, tz=timezone.utc).date().isoformat(),
                }
            )

    regression = None
    if len(all_x) > 1:
        n = len(all_x)
        sum_x = sum(all_x)
        sum_y = sum(all_y)
        sum_xx = sum(x * x for x in all_x)
        sum_xy = sum(x * y for x, y in zip(all_x, all_y))
        denominator = n * sum_xx - sum_x**2
        if denominator != 0:
            slope = (n * sum_xy - sum_x * sum_y) / denominator
            intercept = (sum_y - slope * sum_x) / n
            mean_y = sum_y / n
            ss_tot = sum((y - mean_y) ** 2 for y in all_y)
            ss_res = sum((y - (slope * x + intercept)) ** 2 for x, y in zip(all_x, all_y))
            r2 = 1 - (ss_res / ss_tot) if ss_tot != 0 else 0
            min_x = min(all_x)
            max_x = max(all_x)
            regression = {
                "label": f"Dynamic Fair Spread (y={slope:.4f}x{intercept:+.4f})",
                "slope_per_day": slope,
                "intercept": intercept,
                "r2": r2,
                "point_count": n,
                "points": [
                    {"x": round(max_x, 3), "y": round(slope * max_x + intercept, 2)},
                    {"x": round(min_x, 3), "y": round(slope * min_x + intercept, 2)},
                ],
            }

    payload = {
        "status": "ok",
        "source": "mt5_cache_analysis",
        "spot_symbol": spot_symbol,
        "traces": traces,
        "regression": regression,
        "point_count": len(all_x),
        "dte_min": min(all_x) if all_x else None,
        "dte_max": max(all_x) if all_x else None,
    }
    with MT5_DTE_ANALYSIS_CACHE_LOCK:
        MT5_DTE_ANALYSIS_CACHE["key"] = cache_key
        MT5_DTE_ANALYSIS_CACHE["payload"] = payload
    return payload


def build_backfill_snapshots(
    range_value: str = "5d",
    interval: str = "5m",
    traded_only: bool = False,
) -> list[dict[str, Any]]:
    if is_mt5_history_provider():
        return build_mt5_backfill_snapshots()
    return build_yahoo_backfill_snapshots(range_value, interval, traded_only)


def snapshot_to_row(snapshot: dict[str, Any]) -> dict[str, Any]:
    row: dict[str, Any] = {
        "timestamp_local": snapshot["timestamp_local"],
        "timestamp_utc": snapshot["timestamp_utc"],
        "spot_price": snapshot["spot"]["price"],
        "spot_source": snapshot["spot"]["source"],
        "spot_updated_at": snapshot["spot"]["updated_at"],
        "spot_lag_minutes": snapshot["spot"].get("lag_minutes"),
        "status": snapshot["status"],
        "note": snapshot.get("note", ""),
    }
    for contract in snapshot["contracts"]:
        code = contract["code"]
        row.update(
            {
                f"{code}_price": contract["price"],
                f"{code}_source": contract["source"],
                f"{code}_updated_at": contract["updated_at"],
                f"{code}_lag_minutes": contract.get("lag_minutes"),
                f"{code}_volume": contract["volume"],
                f"{code}_dte": contract["dte"],
                f"{code}_spread": contract["spread"],
                f"{code}_fair_spread": contract["fair_spread"],
                f"{code}_fair_price": contract["fair_price"],
                f"{code}_edge": contract["edge"],
            }
        )
    for pair in snapshot["pairs"]:
        code = pair["code"]
        row.update(
            {
                f"{code}_actual": pair["actual_spread"],
                f"{code}_fair": pair["fair_spread"],
                f"{code}_edge": pair["edge"],
            }
        )
    return row


def snapshot_source_times(snapshot: dict[str, Any]) -> dict[str, datetime]:
    times: dict[str, datetime] = {}
    spot_time = parse_timestamp(snapshot.get("spot", {}).get("updated_at"))
    if spot_time is not None:
        times["spot"] = spot_time
    for contract in snapshot.get("contracts", []):
        updated_at = parse_timestamp(contract.get("updated_at"))
        code = str(contract.get("code") or "")
        if code and updated_at is not None:
            times[code] = updated_at
    return times


def latest_ok_source_times(headers: list[str], rows: list[tuple[Any, ...]]) -> dict[str, datetime]:
    if not rows:
        return {}
    status_index = headers.index("status") if "status" in headers else None
    candidates = reversed(rows)
    for row in candidates:
        status = str(row[status_index] or "") if status_index is not None else "ok"
        if status and status != "ok":
            continue
        result: dict[str, datetime] = {}
        if "spot_updated_at" in headers:
            parsed = parse_timestamp(row[headers.index("spot_updated_at")])
            if parsed is not None:
                result["spot"] = parsed
        for contract in CONFIG["contracts"]:
            code = contract["code"]
            column = f"{code}_updated_at"
            if column not in headers:
                continue
            parsed = parse_timestamp(row[headers.index(column)])
            if parsed is not None:
                result[code] = parsed
        if result:
            return result
    return {}


def live_snapshot_skip_reason(snapshot: dict[str, Any], headers: list[str], rows: list[tuple[Any, ...]]) -> str | None:
    status = str(snapshot.get("status") or "")
    if status != "ok":
        return f"not_saved_status_{status or 'unknown'}"

    current_times = snapshot_source_times(snapshot)
    latest_times = latest_ok_source_times(headers, rows)
    if not current_times or not latest_times:
        return None

    comparable_keys = [key for key in current_times if key in latest_times]
    if comparable_keys and all(current_times[key] <= latest_times[key] for key in comparable_keys):
        return "not_saved_no_new_mt5_tick"
    return None


def append_snapshot(snapshot: dict[str, Any]) -> dict[str, int | str | None]:
    return append_snapshots([snapshot], dedupe=False, live_filter=True)


def history_compact_fields() -> set[str]:
    fields = {
        "timestamp_local",
        "timestamp_utc",
        "spot_price",
        "spot_source",
        "spot_updated_at",
        "spot_lag_minutes",
        "status",
        "note",
    }
    for contract in CONFIG["contracts"]:
        code = contract["code"]
        fields.update(
            {
                f"{code}_price",
                f"{code}_source",
                f"{code}_updated_at",
                f"{code}_lag_minutes",
                f"{code}_dte",
                f"{code}_spread",
                f"{code}_fair_spread",
                f"{code}_edge",
            }
        )
    for pair in contract_pairs():
        code = pair["code"]
        fields.update({f"{code}_actual", f"{code}_fair", f"{code}_edge"})
    return fields


@data_file_locked
def clear_backfill_rows() -> int:
    ensure_workbook()
    workbook = load_workbook(DATA_FILE)
    sheet = workbook["ticks"]
    headers = [cell.value for cell in sheet[1]]
    if "note" not in headers:
        save_workbook(workbook)
        return 0
    note_index = headers.index("note")
    rows = list(sheet.iter_rows(min_row=2, values_only=True))
    kept_rows = []
    removed = 0
    for row in rows:
        note = str(row[note_index] or "")
        if note.startswith("backfill_") or note.startswith("mt5_backfill_"):
            removed += 1
        else:
            kept_rows.append(row)

    if removed:
        sheet.delete_rows(2, sheet.max_row - 1)
        for row in kept_rows:
            sheet.append(row)
        sort_tick_sheet(sheet, headers)
        for row in sheet.iter_rows(min_row=2, max_row=sheet.max_row):
            for cell in row:
                if isinstance(cell.value, (int, float)):
                    cell.number_format = "0.0000"
        autosize_columns(sheet)
    save_workbook(workbook)
    return removed


@data_file_locked
def append_snapshots(
    snapshots: list[dict[str, Any]],
    dedupe: bool = True,
    live_filter: bool = False,
) -> dict[str, int | str | None]:
    ensure_workbook()
    workbook = load_workbook(DATA_FILE)
    sheet = workbook["ticks"]
    headers = [cell.value for cell in sheet[1]]
    timestamp_index = headers.index("timestamp_utc") + 1
    existing_rows = list(sheet.iter_rows(min_row=2, values_only=True)) if live_filter else []
    existing_timestamps = set()
    if dedupe:
        for row in sheet.iter_rows(min_row=2, min_col=timestamp_index, max_col=timestamp_index, values_only=True):
            if row[0]:
                existing_timestamps.add(str(row[0]))

    added = 0
    skipped = 0
    skip_reason: str | None = None
    for snapshot in snapshots:
        if live_filter:
            skip_reason = live_snapshot_skip_reason(snapshot, headers, existing_rows)
            if skip_reason:
                skipped += 1
                continue
        timestamp = str(snapshot.get("timestamp_utc", ""))
        if dedupe and timestamp in existing_timestamps:
            skipped += 1
            skip_reason = "not_saved_duplicate_timestamp"
            continue
        row_map = snapshot_to_row(snapshot)
        appended_row = tuple(row_map.get(header) for header in headers)
        sheet.append(appended_row)
        if live_filter:
            existing_rows.append(appended_row)
        if timestamp:
            existing_timestamps.add(timestamp)
        added += 1

    if added:
        sort_tick_sheet(sheet, headers)
        for row in sheet.iter_rows(min_row=2, max_row=sheet.max_row):
            for cell in row:
                if isinstance(cell.value, (int, float)):
                    cell.number_format = "0.0000"
        autosize_columns(sheet)
        save_workbook(workbook)
    workbook.close()
    return {"added": added, "skipped": skipped, "reason": skip_reason}


@data_file_locked
def read_history(limit: int = 500, compact: bool = False) -> list[dict[str, Any]]:
    limit = max(0, int(limit or 0))
    if not DATA_FILE.exists():
        ensure_workbook()
    stat = DATA_FILE.stat()
    cache_key = (stat.st_mtime_ns, stat.st_size, limit, compact)
    if HISTORY_CACHE.get("key") == cache_key and HISTORY_CACHE.get("rows") is not None:
        return HISTORY_CACHE["rows"]

    workbook = load_workbook(DATA_FILE, data_only=True, read_only=True)
    try:
        sheet = workbook["ticks"]
        headers = [cell.value for cell in sheet[1]]
        max_row = sheet.max_row or 1
        start_row = 2
        if limit > 0 and max_row > limit + 1:
            start_row = max(2, max_row - limit + 1)

        raw_history = [dict(zip(headers, values)) for values in sheet.iter_rows(min_row=start_row, values_only=True)]
        raw_history.sort(key=lambda row: str(row.get("timestamp_utc") or row.get("timestamp_local") or ""))
        if limit > 0:
            raw_history = raw_history[-limit:]

        if compact:
            fields = history_compact_fields()
            last_index = len(raw_history) - 1
            history = [
                row if index == last_index else {key: row.get(key) for key in fields if key in row}
                for index, row in enumerate(raw_history)
            ]
        else:
            history = raw_history
        HISTORY_CACHE["key"] = cache_key
        HISTORY_CACHE["rows"] = history
        return history
    finally:
        workbook.close()


class ArbitrageGoldHandler(BaseHTTPRequestHandler):
    server_version = "ArbitrageGold/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        sys.stderr.write("%s - - [%s] %s\n" % (self.client_address[0], self.log_date_time_string(), format % args))

    def send_json(self, payload: dict[str, Any] | list[Any], status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False, default=json_default).encode("utf-8")
        use_gzip = len(body) > 1024 and "gzip" in self.headers.get("Accept-Encoding", "").lower()
        if use_gzip:
            body = gzip.compress(body)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message: str, status: int = 500) -> None:
        self.send_json({"status": "error", "message": message}, status=status)

    def read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        body = self.rfile.read(length).decode("utf-8")
        if not body.strip():
            return {}
        return json.loads(body)

    def serve_file(self, path: Path, download_name: str | None = None) -> None:
        if not path.exists() or not path.is_file():
            self.send_error_json("File not found", HTTPStatus.NOT_FOUND)
            return
        content = path.read_bytes()
        content_type = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        try:
            if path == "/api/config":
                self.send_json(
                    {
                        "config": CONFIG,
                        "workbook": str(DATA_FILE),
                        "pairs": contract_pairs(),
                    }
                )
                return
            if path == "/api/history":
                query = parse_qs(parsed.query)
                limit = int(query.get("limit", ["500"])[0])
                compact = parse_bool(query.get("compact", ["0"])[0])
                self.send_json({"rows": read_history(limit=limit, compact=compact)})
                return
            if path == "/api/mt5/dte-analysis":
                self.send_json(build_mt5_dte_analysis())
                return
            if path == "/api/mt5/trading-costs":
                self.send_json(build_mt5_trading_costs())
                return
            if path == "/api/carry-inputs":
                self.send_json(build_carry_inputs())
                return
            if path == "/api/workbook":
                with DATA_FILE_LOCK:
                    ensure_workbook()
                    self.serve_file(DATA_FILE, DATA_FILE.name)
                return
            if path in ["/", "/index.html"]:
                self.serve_file(BASE_DIR / "static" / "index.html")
                return
            if path.startswith("/static/"):
                requested = (BASE_DIR / path.lstrip("/")).resolve()
                if not str(requested).startswith(str((BASE_DIR / "static").resolve())):
                    self.send_error_json("Invalid static path", HTTPStatus.BAD_REQUEST)
                    return
                self.serve_file(requested)
                return
            self.send_error_json("Route not found", HTTPStatus.NOT_FOUND)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self.send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/api/refresh":
                payload = self.read_json_body()
                snapshot = build_snapshot(payload)
                snapshot["save_result"] = append_snapshot(snapshot)
                self.send_json(snapshot)
                return
            if parsed.path == "/api/backfill":
                payload = self.read_json_body()
                range_value = str(payload.get("range", "200d"))
                interval = str(payload.get("interval", "1d"))
                traded_only = bool(payload.get("traded_only", True))
                removed = clear_backfill_rows() if payload.get("replace_backfill", True) else 0
                snapshots = build_backfill_snapshots(
                    range_value=range_value,
                    interval=interval,
                    traded_only=traded_only,
                )
                result = append_snapshots(snapshots, dedupe=True)
                latest = snapshots[-1] if snapshots else None
                self.send_json(
                    {
                        "status": "ok",
                        "range": range_value,
                        "interval": interval,
                        "traded_only": traded_only,
                        "generated": len(snapshots),
                        "added": result["added"],
                        "skipped": result["skipped"],
                        "removed_old_backfill": removed,
                        "latest": latest,
                        "note": (
                            f"MT5 {mt5_timeframe_name()} history uses MTS {spot_mt5_symbol()} and MTS CMX.GCE broker data."
                            if is_mt5_history_provider()
                            else "Spot intraday history uses GC=F anchored proxy when direct spot history is unavailable."
                        ),
                    }
                )
                return
            if parsed.path == "/api/contracts/update":
                payload = self.read_json_body()
                current_code = str(payload.get("current_code") or "").strip()
                symbol = str(payload.get("symbol") or "").strip()
                result = update_config_contract_symbol(current_code, symbol)
                self.send_json(
                    {
                        "status": "ok",
                        **result,
                        "config": CONFIG,
                        "pairs": contract_pairs(),
                    }
                )
                return
            if parsed.path == "/api/trading-costs/update":
                payload = self.read_json_body()
                result = update_trading_cost_config(payload)
                self.send_json(
                    {
                        "status": "ok",
                        "trading_costs": result,
                        "config": CONFIG,
                    }
                )
                return
            if parsed.path == "/api/carry-inputs/update":
                payload = self.read_json_body()
                result = update_carry_input_config(payload)
                self.send_json(
                    {
                        "status": "ok",
                        "carry_inputs": result,
                        "config": CONFIG,
                    }
                )
                return
            self.send_error_json("Route not found", HTTPStatus.NOT_FOUND)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self.send_error_json(str(exc), HTTPStatus.INTERNAL_SERVER_ERROR)


def main() -> None:
    ensure_workbook()
    host = CONFIG.get("host", "127.0.0.1")
    port = int(CONFIG.get("port", 8765))
    server = ThreadingHTTPServer((host, port), ArbitrageGoldHandler)
    print(f"{CONFIG['app_name']} running at http://{host}:{port}")
    print(f"Excel data file: {DATA_FILE}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
