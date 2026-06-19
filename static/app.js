const state = {
  config: null,
  pairs: [],
  allRows: [],
  rows: [],
  dteAnalysis: null,
  tradingCosts: null,
  carryInputs: null,
  tradingCostOverrides: {
    swapRatePercent: null,
    spotCommissionPerSide: null,
    futuresCommissionPerSide: null,
    contractSizeOz: null,
    spotMargin: null,
    futuresMargin: null,
    percentBasis: null,
  },
  netCostControlsOpen: false,
  carryInputsOpen: false,
  calendarTheoryOpen: true,
  calendarDynamicOpen: true,
  contractEdgeMode: "carry",
  spotFuturesTechContractCode: null,
  spotFuturesTechTimeframe: "H1",
  latest: null,
  charts: {},
  autoTimer: null,
  selectedContractCodes: new Set(),
};

const numberFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const compactFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const FAIR_FIT_LOOKBACK_DAYS = 90;
const CONTRACT_SELECTION_STORAGE_KEY = "arbitrageGold.selectedContracts";
const TRADING_COST_INPUT_STORAGE_KEY = "arbitrageGold.netReturnCostInputs.100oz";
const NET_COST_CONTROLS_STORAGE_KEY = "arbitrageGold.netReturnCostControlsOpen";
const CARRY_INPUTS_STORAGE_KEY = "arbitrageGold.carryInputsOpen";
const CALENDAR_THEORY_STORAGE_KEY = "arbitrageGold.calendarTheoryOpen";
const CALENDAR_DYNAMIC_STORAGE_KEY = "arbitrageGold.calendarDynamicOpen";
const CONTRACT_EDGE_MODE_STORAGE_KEY = "arbitrageGold.contractEdgeMode";
const SPOT_FUTURES_TECH_STORAGE_KEY = "arbitrageGold.spotFuturesTechnical";
const SPOT_FUTURES_SD_WINDOW_ROWS = 864;
const SPOT_FUTURES_SD_MIN_ROWS = 120;
const CALENDAR_SPREAD_DISPLAY_DAYS = 35;
const SPOT_FUTURES_TECH_TIMEFRAMES = [
  { value: "H1", label: "1H", minutes: 60, gapMinutes: 180 },
  { value: "H4", label: "4H", minutes: 240, gapMinutes: 720 },
  { value: "D1", label: "1D", minutes: 1440, gapMinutes: 4320 },
];
const SPOT_FUTURES_TECH_DISPLAY_BARS = 120;
const DEFAULT_TRADING_COSTS = {
  spot_swap_rate: 0.03,
  spot_commission_per_oz_per_side: 0,
  futures_commission_per_oz_per_side: 0,
  spot_legs: 2,
  futures_legs: 2,
  contract_size_oz: null,
  spot_margin: null,
  futures_margin: null,
  day_count: 365,
  unit: "USD/oz",
};

function fairFitLookbackLabel() {
  return `${FAIR_FIT_LOOKBACK_DAYS}D`;
}

function asNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function money(value) {
  const numeric = asNumber(value);
  return numeric === null ? "-" : numberFormat.format(numeric);
}

function signed(value) {
  const numeric = asNumber(value);
  if (numeric === null) return "-";
  return `${numeric > 0 ? "+" : ""}${numberFormat.format(numeric)}`;
}

function percent(value) {
  const numeric = asNumber(value);
  return numeric === null ? "-" : `${numberFormat.format(numeric)}%`;
}

function ratePercent(value) {
  const numeric = asNumber(value);
  return numeric === null ? "-" : percent(numeric * 100);
}

function lagText(value) {
  const numeric = asNumber(value);
  if (numeric === null) return "-";
  if (numeric < 1) return "<1m";
  return `${Math.round(numeric)}m`;
}

function lagClass(value) {
  const numeric = asNumber(value);
  if (numeric === null) return "negative";
  const freshness = state.config?.freshness || {};
  const staleAfter = freshness.stale_after_minutes ?? 30;
  const warningAfter = freshness.warning_after_minutes ?? 15;
  if (numeric > staleAfter) return "negative";
  if (numeric > warningAfter) return "";
  return "positive";
}

function historyTimeframeName() {
  return String(state.config?.mt5?.history_timeframe || "H1").toUpperCase();
}

function historyBackfillNote() {
  return `mt5_backfill_${historyTimeframeName().toLowerCase()}`;
}

function spotLabel() {
  return state.config?.spot?.label || state.config?.spot?.code || "Spot";
}

function allContractCodes() {
  return (state.config?.contracts || []).map((contract) => contract.code);
}

function saveSelectedContractCodes() {
  try {
    localStorage.setItem(CONTRACT_SELECTION_STORAGE_KEY, JSON.stringify([...state.selectedContractCodes]));
  } catch (error) {
    console.warn("Unable to save selected futures:", error.message);
  }
}

function loadTradingCostOverrides() {
  try {
    const raw = localStorage.getItem(TRADING_COST_INPUT_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    state.tradingCostOverrides = {
      ...state.tradingCostOverrides,
      swapRatePercent: asNumber(parsed.swapRatePercent),
      spotCommissionPerSide: asNumber(parsed.spotCommissionPerSide),
      futuresCommissionPerSide: asNumber(parsed.futuresCommissionPerSide),
      contractSizeOz: asNumber(parsed.contractSizeOz),
      spotMargin: asNumber(parsed.spotMargin),
      futuresMargin: asNumber(parsed.futuresMargin),
      percentBasis:
        parsed.percentBasis === "margin" || parsed.percentBasis === "value"
          ? parsed.percentBasis
          : null,
    };
  } catch (error) {
    console.warn("Unable to load net return cost inputs:", error.message);
  }
}

function saveTradingCostOverrides() {
  try {
    localStorage.setItem(TRADING_COST_INPUT_STORAGE_KEY, JSON.stringify(state.tradingCostOverrides));
  } catch (error) {
    console.warn("Unable to save net return cost inputs:", error.message);
  }
}

function loadNetCostControlsState() {
  try {
    state.netCostControlsOpen = localStorage.getItem(NET_COST_CONTROLS_STORAGE_KEY) === "1";
  } catch (error) {
    state.netCostControlsOpen = false;
  }
}

function saveNetCostControlsState() {
  try {
    localStorage.setItem(NET_COST_CONTROLS_STORAGE_KEY, state.netCostControlsOpen ? "1" : "0");
  } catch (error) {
    console.warn("Unable to save net return cost panel state:", error.message);
  }
}

function syncNetCostControlsVisibility() {
  const panel = document.querySelector("#netCostControls");
  const button = document.querySelector("#netCostToggleButton");
  if (!panel || !button) return;
  panel.hidden = !state.netCostControlsOpen;
  button.setAttribute("aria-expanded", state.netCostControlsOpen ? "true" : "false");
  button.classList.toggle("active", state.netCostControlsOpen);
  const label = button.querySelector("span");
  if (label) label.textContent = state.netCostControlsOpen ? "Hide" : "Cost";
}

function currentNetPercentBasis() {
  return tradingCostSettings().percent_basis === "margin" ? "margin" : "value";
}

function syncNetPercentBasisTabs() {
  const activeBasis = currentNetPercentBasis();
  document.querySelectorAll("[data-net-basis]").forEach((button) => {
    const isActive = button.dataset.netBasis === activeBasis;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

function loadCarryInputsState() {
  try {
    state.carryInputsOpen = localStorage.getItem(CARRY_INPUTS_STORAGE_KEY) === "1";
  } catch (error) {
    state.carryInputsOpen = false;
  }
}

function saveCarryInputsState() {
  try {
    localStorage.setItem(CARRY_INPUTS_STORAGE_KEY, state.carryInputsOpen ? "1" : "0");
  } catch (error) {
    console.warn("Unable to save carry inputs panel state:", error.message);
  }
}

function loadSpotFuturesTechState() {
  try {
    const raw = localStorage.getItem(SPOT_FUTURES_TECH_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (typeof parsed.contractCode === "string") {
      state.spotFuturesTechContractCode = parsed.contractCode;
    }
    if (SPOT_FUTURES_TECH_TIMEFRAMES.some((item) => item.value === parsed.timeframe)) {
      state.spotFuturesTechTimeframe = parsed.timeframe;
    }
  } catch (error) {
    console.warn("Unable to load spot futures technical chart state:", error.message);
  }
}

function saveSpotFuturesTechState() {
  try {
    localStorage.setItem(
      SPOT_FUTURES_TECH_STORAGE_KEY,
      JSON.stringify({
        contractCode: state.spotFuturesTechContractCode,
        timeframe: state.spotFuturesTechTimeframe,
      }),
    );
  } catch (error) {
    console.warn("Unable to save spot futures technical chart state:", error.message);
  }
}

function syncCarryInputsVisibility() {
  const panel = document.querySelector("#carryInputGrid");
  const button = document.querySelector("#carryInputToggleButton");
  if (!panel || !button) return;
  panel.hidden = !state.carryInputsOpen;
  button.setAttribute("aria-expanded", state.carryInputsOpen ? "true" : "false");
  button.classList.toggle("active", state.carryInputsOpen);
  const label = button.querySelector("span");
  if (label) label.textContent = state.carryInputsOpen ? "Hide" : "Show";
  const icon = button.querySelector("i");
  if (icon) icon.setAttribute("data-lucide", state.carryInputsOpen ? "eye-off" : "eye");
}

function loadCalendarSectionState() {
  try {
    const theory = localStorage.getItem(CALENDAR_THEORY_STORAGE_KEY);
    const dynamic = localStorage.getItem(CALENDAR_DYNAMIC_STORAGE_KEY);
    state.calendarTheoryOpen = theory === null ? true : theory === "1";
    state.calendarDynamicOpen = dynamic === null ? true : dynamic === "1";
  } catch (error) {
    state.calendarTheoryOpen = true;
    state.calendarDynamicOpen = true;
  }
}

function saveCalendarSectionState(section) {
  const key = section === "dynamic" ? CALENDAR_DYNAMIC_STORAGE_KEY : CALENDAR_THEORY_STORAGE_KEY;
  const open = section === "dynamic" ? state.calendarDynamicOpen : state.calendarTheoryOpen;
  try {
    localStorage.setItem(key, open ? "1" : "0");
  } catch (error) {
    console.warn("Unable to save calendar section state:", error.message);
  }
}

function resizeVisibleCharts() {
  requestAnimationFrame(() => {
    Object.values(state.charts).forEach((chart) => {
      if (chart?.type === "plotly" && chart.element && window.Plotly) {
        window.Plotly.Plots.resize(chart.element);
      } else if (chart?.resize) {
        chart.resize();
      }
    });
  });
}

function syncCalendarSectionVisibility(section) {
  const openKey = section === "dynamic" ? "calendarDynamicOpen" : "calendarTheoryOpen";
  const buttonSelector = section === "dynamic" ? "#calendarDynamicToggleButton" : "#calendarTheoryToggleButton";
  const panels = document.querySelectorAll(`[data-calendar-section="${section}"]`);
  const button = document.querySelector(buttonSelector);
  const isOpen = Boolean(state[openKey]);
  panels.forEach((panel) => {
    panel.hidden = !isOpen;
  });
  if (button) {
    button.setAttribute("aria-expanded", isOpen ? "true" : "false");
    button.classList.toggle("active", isOpen);
    const label = button.querySelector("span");
    if (label) label.textContent = isOpen ? "Hide" : "Show";
    const icon = button.querySelector("i");
    if (icon) icon.setAttribute("data-lucide", isOpen ? "eye-off" : "eye");
  }
  if (isOpen) resizeVisibleCharts();
}

function syncCalendarSectionsVisibility() {
  syncCalendarSectionVisibility("theory");
  syncCalendarSectionVisibility("dynamic");
}

function loadContractEdgeModeState() {
  try {
    const value = localStorage.getItem(CONTRACT_EDGE_MODE_STORAGE_KEY);
    if (value === "dynamic" || value === "carry") {
      state.contractEdgeMode = value;
    }
  } catch (error) {
    state.contractEdgeMode = "carry";
  }
}

function saveContractEdgeModeState() {
  try {
    localStorage.setItem(CONTRACT_EDGE_MODE_STORAGE_KEY, state.contractEdgeMode);
  } catch (error) {
    console.warn("Unable to save contract edge mode:", error.message);
  }
}

function currentContractEdgeMode() {
  return state.contractEdgeMode === "dynamic" ? "dynamic" : "carry";
}

function syncContractEdgeModeTabs() {
  const activeMode = currentContractEdgeMode();
  document.querySelectorAll("[data-contract-edge-mode]").forEach((button) => {
    const isActive = button.dataset.contractEdgeMode === activeMode;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

function initializeSelectedContracts() {
  state.selectedContractCodes = new Set(allContractCodes());
}

function isContractSelected(code) {
  return state.config?.contracts?.some((contract) => contract.code === code) || false;
}

function selectedContracts() {
  return state.config?.contracts || [];
}

function toggleSelectedContract(code) {
  return code;
}

function selectedContractCodesText() {
  return selectedContracts().map((contract) => contract.code).join(", ");
}

function spotFuturesTechTimeframe() {
  return (
    SPOT_FUTURES_TECH_TIMEFRAMES.find((item) => item.value === state.spotFuturesTechTimeframe) ||
    SPOT_FUTURES_TECH_TIMEFRAMES[0]
  );
}

function ensureSpotFuturesTechSelection() {
  const contracts = state.config?.contracts || [];
  if (!contracts.length) return null;
  if (!contracts.some((contract) => contract.code === state.spotFuturesTechContractCode)) {
    state.spotFuturesTechContractCode = contracts[0].code;
  }
  if (!SPOT_FUTURES_TECH_TIMEFRAMES.some((item) => item.value === state.spotFuturesTechTimeframe)) {
    state.spotFuturesTechTimeframe = "H1";
  }
  return contractByCode(state.spotFuturesTechContractCode) || contracts[0];
}

function syncSpotFuturesTechControls() {
  const contract = ensureSpotFuturesTechSelection();
  const symbolTabs = document.querySelector("#spotFuturesTechSymbolTabs");
  if (symbolTabs && state.config?.contracts) {
    const tabsHtml = state.config.contracts
      .map(
        (item) =>
          `<button type="button" data-spot-tech-symbol="${item.code}" aria-pressed="false">${item.code}</button>`,
      )
      .join("");
    if (symbolTabs.innerHTML !== tabsHtml) {
      symbolTabs.innerHTML = tabsHtml;
    }
    symbolTabs.querySelectorAll("[data-spot-tech-symbol]").forEach((button) => {
      const isActive = contract && button.dataset.spotTechSymbol === contract.code;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
  }
  document.querySelectorAll("[data-spot-tech-tf]").forEach((button) => {
    const isActive = button.dataset.spotTechTf === state.spotFuturesTechTimeframe;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
  });
}

function contractCodeFromAnalysisTrace(trace) {
  return (
    state.config?.contracts?.find(
      (contract) =>
        trace?.code === contract.code ||
        trace?.label === contract.code ||
        trace?.label === contract.label ||
        trace?.label === chartContractLabel(contract),
    )?.code || null
  );
}

function contractLegendRank(code) {
  const index = (state.config?.contracts || []).findIndex((contract) => contract.code === code);
  return index >= 0 ? 10 + index : 50;
}

function isPlottableRow(row) {
  const status = String(row?.status || "");
  return !status || status === "ok";
}

function isSyncedHistoryRow(row) {
  const status = String(row?.status || "");
  return String(row?.note || "") === historyBackfillNote() && (!status || status === "ok" || status === "partial");
}

function shortTime(timestamp) {
  if (!timestamp) return "-";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return String(timestamp);
  return date.toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderExternalLink(label, url) {
  const text = escapeHtml(label || url || "-");
  if (!url) return text;
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${text}</a>`;
}

function carryModeLabel(mode) {
  return mode === "source" ? "Source" : "Manual";
}

function carryRateInputValue(rate) {
  const numeric = asNumber(rate);
  return numeric === null ? "" : inputNumberValue(numeric * 100, 4);
}

function edgeClass(value) {
  const numeric = asNumber(value);
  if (numeric === null || numeric === 0) return "";
  return numeric > 0 ? "positive" : "negative";
}

function setStatus(kind, text) {
  const pill = document.querySelector("#statusPill");
  pill.className = `status-pill ${kind || ""}`.trim();
  pill.textContent = text;
}

async function getJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message || response.statusText);
  return payload;
}

async function postJson(url, body = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message || response.statusText);
  return payload;
}

function destroyChart(id) {
  if (state.charts[id]) {
    if (state.charts[id].type === "plotly" && window.Plotly) {
      window.Plotly.purge(state.charts[id].element);
    } else {
      state.charts[id].destroy();
    }
    delete state.charts[id];
  }
}

function resizeVisibleCharts() {
  Object.values(state.charts).forEach((chart) => {
    if (chart?.type === "plotly") {
      if (chart.element?.isConnected && window.Plotly) window.Plotly.Plots.resize(chart.element);
      return;
    }
    if (typeof chart?.resize === "function") chart.resize();
  });
}

function setWorkspacePage(pageKey) {
  const pages = [...document.querySelectorAll("[data-app-page]")];
  const tabs = [...document.querySelectorAll("[data-app-tab]")];
  const nextPage = pages.some((page) => page.dataset.appPage === pageKey) ? pageKey : "arbitrage";

  pages.forEach((page) => {
    const active = page.dataset.appPage === nextPage;
    page.hidden = !active;
    page.classList.toggle("active", active);
  });

  tabs.forEach((tab) => {
    const active = tab.dataset.appTab === nextPage;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-pressed", String(active));
  });

  if (nextPage === "arbitrage") {
    window.setTimeout(resizeVisibleCharts, 80);
  }
}

function setupWorkspaceTabs() {
  document.querySelectorAll("[data-app-tab]").forEach((button) => {
    button.addEventListener("click", () => setWorkspacePage(button.dataset.appTab));
  });
  setWorkspacePage("arbitrage");
}

function chartDefaults() {
  Chart.defaults.color = "#9aa8bb";
  Chart.defaults.borderColor = "rgba(154, 168, 187, 0.2)";
  Chart.defaults.font.family =
    'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
}

function contractByCode(code) {
  return state.config.contracts.find((contract) => contract.code === code);
}

function chartContractLabel(contract) {
  const match = contract.code.match(/^(GCE|MGC)([FGHJKMNQUVXZ])(\d{2})$/);
  if (!match) return contract.code;
  return `CMX.${match[1]}${match[2]}${match[3].slice(-1)}`;
}

function sortContractsFarToNear(contracts) {
  return [...contracts].sort((a, b) => (asNumber(b.dte) ?? -Infinity) - (asNumber(a.dte) ?? -Infinity));
}

function convergenceReturnForContract(contract, spotPrice) {
  const spread = asNumber(contract?.spread);
  const spot = asNumber(spotPrice);
  const dte = asNumber(contract?.dte);
  const grossPercent = spread !== null && spot !== null && spot !== 0 ? (spread / spot) * 100 : null;
  const annualizedPercent =
    grossPercent !== null && dte !== null && dte > 0 ? grossPercent * (365 / dte) : null;
  return { spread, grossPercent, annualizedPercent, dte };
}

function tradingCostSettings() {
  const settings = {
    percent_basis: "value",
    ...DEFAULT_TRADING_COSTS,
    ...(state.config?.trading_costs || {}),
    ...(state.tradingCosts?.config || {}),
  };
  const spotSwapLong = asNumber(state.tradingCosts?.spot?.swap_long);
  const spotSwapMode = asNumber(state.tradingCosts?.spot?.swap_mode);
  if (spotSwapLong !== null && (spotSwapMode === 5 || spotSwapMode === 6)) {
    settings.spot_swap_rate = Math.abs(spotSwapLong) / 100;
    settings.spot_swap_rate_source = "mt5";
  } else {
    settings.spot_swap_rate_source = "config";
  }
  const overrides = state.tradingCostOverrides || {};
  if (asNumber(overrides.swapRatePercent) !== null) {
    settings.spot_swap_rate = asNumber(overrides.swapRatePercent) / 100;
    settings.spot_swap_rate_source = "manual";
  }
  if (asNumber(overrides.spotCommissionPerSide) !== null) {
    settings.spot_commission_per_oz_per_side = asNumber(overrides.spotCommissionPerSide);
  }
  if (asNumber(overrides.futuresCommissionPerSide) !== null) {
    settings.futures_commission_per_oz_per_side = asNumber(overrides.futuresCommissionPerSide);
  }
  if (asNumber(overrides.contractSizeOz) !== null) {
    settings.contract_size_oz = asNumber(overrides.contractSizeOz);
  } else {
    settings.contract_size_oz = defaultContractSizeOz();
  }
  if (asNumber(overrides.spotMargin) !== null) {
    settings.spot_margin = asNumber(overrides.spotMargin);
  } else {
    settings.spot_margin = asNumber(state.tradingCosts?.spot?.margin_initial);
  }
  if (asNumber(overrides.futuresMargin) !== null) {
    settings.futures_margin = asNumber(overrides.futuresMargin);
  }
  if (overrides.percentBasis === "margin" || overrides.percentBasis === "value") {
    settings.percent_basis = overrides.percentBasis;
  }
  return settings;
}

function annualRateFraction(value) {
  const numeric = asNumber(value);
  if (numeric === null) return 0;
  return Math.abs(numeric) > 1 ? numeric / 100 : numeric;
}

function commissionCostPerContract(settings) {
  const spotCommission = asNumber(settings.spot_commission_per_oz_per_side) ?? 0;
  const futuresCommission = asNumber(settings.futures_commission_per_oz_per_side) ?? 0;
  const spotLegs = asNumber(settings.spot_legs) ?? 2;
  const futuresLegs = asNumber(settings.futures_legs) ?? 2;
  return spotCommission * spotLegs + futuresCommission * futuresLegs;
}

function commissionCostPerOz(settings, contractSizeOz) {
  const totalCommission = commissionCostPerContract(settings);
  return contractSizeOz !== null && contractSizeOz > 0 ? totalCommission / contractSizeOz : null;
}

function symbolContractSizeOz(meta) {
  const tickValue = asNumber(meta?.trade_tick_value_profit) ?? asNumber(meta?.trade_tick_value);
  const tickSize = asNumber(meta?.trade_tick_size);
  if (tickValue !== null && tickSize !== null && tickSize > 0) {
    return tickValue / tickSize;
  }
  return asNumber(meta?.trade_contract_size);
}

function defaultContractSizeOz() {
  const contracts = state.tradingCosts?.contracts || {};
  for (const contract of state.config?.contracts || []) {
    const size = symbolContractSizeOz(contracts[contract.code]);
    if (size !== null && size > 0) return size;
  }
  const spotSize = symbolContractSizeOz(state.tradingCosts?.spot);
  return spotSize !== null && spotSize > 0 ? spotSize : null;
}

function defaultFuturesMargin() {
  const contracts = state.tradingCosts?.contracts || {};
  for (const contract of state.config?.contracts || []) {
    const margin = asNumber(contracts[contract.code]?.margin_initial);
    if (margin !== null) return margin;
  }
  return null;
}

function contractSizeOzForContract(contract, settings) {
  const manualSize = asNumber(settings.contract_size_oz);
  if (manualSize !== null && manualSize > 0) return manualSize;
  const metaSize = symbolContractSizeOz(state.tradingCosts?.contracts?.[contract?.code]);
  if (metaSize !== null && metaSize > 0) return metaSize;
  const fallbackSize = symbolContractSizeOz(state.tradingCosts?.spot);
  return fallbackSize !== null && fallbackSize > 0 ? fallbackSize : null;
}

function marginBaseForContract(contract, settings) {
  const spotMargin = asNumber(settings.spot_margin) ?? asNumber(state.tradingCosts?.spot?.margin_initial);
  const futuresMargin =
    asNumber(settings.futures_margin) ?? asNumber(state.tradingCosts?.contracts?.[contract?.code]?.margin_initial);
  if (spotMargin === null || futuresMargin === null) return null;
  return spotMargin + futuresMargin;
}

function returnBaseForContract(contract, spotPrice, settings) {
  if (settings.percent_basis === "margin") {
    return marginBaseForContract(contract, settings);
  }
  const spot = asNumber(spotPrice);
  const contractSizeOz = contractSizeOzForContract(contract, settings);
  return spot !== null && contractSizeOz !== null ? spot * contractSizeOz : spot;
}

function returnBaseLabel(settings) {
  return settings.percent_basis === "margin" ? "Margin" : "Value";
}

function netConvergenceReturnForContract(contract, spotPrice) {
  const base = convergenceReturnForContract(contract, spotPrice);
  const spot = asNumber(spotPrice);
  const settings = tradingCostSettings();
  const dayCount = asNumber(settings.day_count) || 365;
  const swapRate = annualRateFraction(settings.spot_swap_rate);
  const contractSizeOz = contractSizeOzForContract(contract, settings);
  const swapCost =
    spot !== null && base.dte !== null && base.dte > 0 ? (spot * swapRate * base.dte) / dayCount : null;
  const commissionCostAmount = commissionCostPerContract(settings);
  const commissionCost = commissionCostPerOz(settings, contractSizeOz);
  const totalCost = swapCost === null || commissionCost === null ? null : swapCost + commissionCost;
  const netGain = base.spread === null || totalCost === null ? null : base.spread - totalCost;
  const totalNetGain = netGain !== null && contractSizeOz !== null ? netGain * contractSizeOz : null;
  const totalGrossGain = base.spread !== null && contractSizeOz !== null ? base.spread * contractSizeOz : null;
  const totalCostAmount =
    swapCost !== null && contractSizeOz !== null ? swapCost * contractSizeOz + commissionCostAmount : null;
  const percentBase = returnBaseForContract(contract, spotPrice, settings);
  const netPercent =
    totalNetGain !== null && percentBase !== null && percentBase !== 0 ? (totalNetGain / percentBase) * 100 : null;
  const netAnnualizedPercent =
    netPercent !== null && base.dte !== null && base.dte > 0 ? netPercent * (365 / base.dte) : null;
  return {
    ...base,
    spot,
    contractSizeOz,
    percentBase,
    percentBasis: settings.percent_basis,
    swapRate,
    swapCost,
    commissionCost,
    commissionCostAmount,
    totalCost,
    netGain,
    totalNetGain,
    totalGrossGain,
    totalCostAmount,
    netPercent,
    netAnnualizedPercent,
  };
}

function tradingCostSourceText() {
  const settings = tradingCostSettings();
  if (settings.spot_swap_rate_source === "manual") {
    return "Manual input";
  }
  if (state.tradingCosts?.commission_fields_available) {
    return settings.spot_swap_rate_source === "mt5" ? "MT5 swap + fields" : "MT5 fields + config";
  }
  if (state.tradingCosts?.source === "config_fallback" || state.tradingCosts?.status === "partial") {
    return settings.spot_swap_rate_source === "mt5" ? "MT5 swap + config" : "Config fallback";
  }
  return settings.spot_swap_rate_source === "mt5" ? "MT5 swap + config" : "MT5 meta + config";
}

function riskFreeRateForDte(model, dte) {
  const fallback = asNumber(model?.risk_free_rate) ?? 0;
  const numericDte = asNumber(dte);
  const curve = Array.isArray(model?.risk_free_curve)
    ? model.risk_free_curve
        .map((point) => ({
          days: asNumber(point.days),
          rate: asNumber(point.rate),
          tenor: point.tenor,
        }))
        .filter((point) => point.days !== null && point.rate !== null)
        .sort((left, right) => left.days - right.days)
    : [];

  if (numericDte === null || curve.length === 0) return fallback;
  if (numericDte <= curve[0].days) return curve[0].rate;
  const last = curve[curve.length - 1];
  if (numericDte >= last.days) return last.rate;

  for (let index = 1; index < curve.length; index += 1) {
    const left = curve[index - 1];
    const right = curve[index];
    if (numericDte <= right.days) {
      const span = right.days - left.days;
      if (span <= 0) return right.rate;
      const weight = (numericDte - left.days) / span;
      return left.rate + (right.rate - left.rate) * weight;
    }
  }
  return fallback;
}

function costOfCarryNetRate(model, dte) {
  return (
    riskFreeRateForDte(model, dte) +
    (asNumber(model?.storage_rate) ?? 0) +
    (asNumber(model?.insurance_rate) ?? 0) -
    (asNumber(model?.lease_rate) ?? 0) -
    (asNumber(model?.convenience_yield) ?? 0)
  );
}

function fairSpreadForCostOfCarry(model, dte, spotPrice) {
  const numericDte = asNumber(dte);
  const spot = asNumber(spotPrice);
  const dayCount = asNumber(model?.day_count) ?? 365;
  if (numericDte === null || spot === null || dayCount <= 0) return null;
  const years = numericDte / dayCount;
  const netRate = costOfCarryNetRate(model, numericDte);
  const value =
    model?.compounding === "simple"
      ? spot * netRate * years
      : spot * (Math.exp(netRate * years) - 1);
  return model.clamp_non_negative ? Math.max(0, value) : value;
}

function fairSpreadForModel(model, dte, context = {}) {
  if (model?.method === "cost_of_carry") {
    return fairSpreadForCostOfCarry(model, dte, context.spotPrice);
  }
  const numericDte = asNumber(dte);
  const slope = asNumber(model?.slope_per_day);
  const intercept = asNumber(model?.intercept);
  if (numericDte === null || slope === null || intercept === null) return null;
  const value = slope * numericDte + intercept;
  return model.clamp_non_negative ? Math.max(0, value) : value;
}

function fairSpreadAtDte(dte) {
  return fairSpreadForModel(state.config.fair_value, dte);
}

function fairCurveData(model, minDte, maxDte, fairStep, context = {}) {
  const data = [];
  for (let dte = maxDte; dte >= minDte; dte -= fairStep) {
    const y = fairSpreadForModel(model, dte, context);
    if (y !== null) data.push({ x: dte, y });
  }
  if (!data.some((point) => point.x === minDte)) {
    const y = fairSpreadForModel(model, minDte, context);
    if (y !== null) data.push({ x: minDte, y });
  }
  return data;
}

function linearRegression(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const n = points.length;
  const sumX = points.reduce((sum, point) => sum + point.x, 0);
  const sumY = points.reduce((sum, point) => sum + point.y, 0);
  const sumXX = points.reduce((sum, point) => sum + point.x * point.x, 0);
  const sumXY = points.reduce((sum, point) => sum + point.x * point.y, 0);
  const denominator = n * sumXX - sumX ** 2;
  if (denominator === 0) return null;
  const slope = (n * sumXY - sumX * sumY) / denominator;
  const intercept = (sumY - slope * sumX) / n;
  const meanY = sumY / n;
  const ssTot = points.reduce((sum, point) => sum + (point.y - meanY) ** 2, 0);
  const ssRes = points.reduce((sum, point) => sum + (point.y - (slope * point.x + intercept)) ** 2, 0);
  const r2 = ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  return {
    method: "linear_spread_by_dte",
    label: `Dynamic Fair ${fairFitLookbackLabel()} (y=${slope.toFixed(4)}x${intercept >= 0 ? "+" : ""}${intercept.toFixed(4)})`,
    slope_per_day: slope,
    intercept,
    r2,
    point_count: n,
    clamp_non_negative: true,
  };
}

function rowsWithinDays(rows, days) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const timestamps = rows
    .map((row) => new Date(row.timestamp_utc || row.timestamp_local || 0).getTime())
    .filter(Number.isFinite);
  if (timestamps.length === 0) return [];
  const latestTime = Math.max(...timestamps);
  const cutoff = latestTime - days * 86400 * 1000;
  return rows.filter((row) => {
    const time = new Date(row.timestamp_utc || row.timestamp_local || 0).getTime();
    return Number.isFinite(time) && time >= cutoff;
  });
}

function rowsBetweenDaysAgo(rows, olderDaysAgo, newerDaysAgo) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const timestamps = rows
    .map((row) => new Date(row.timestamp_utc || row.timestamp_local || 0).getTime())
    .filter(Number.isFinite);
  if (timestamps.length === 0) return [];
  const latestTime = Math.max(...timestamps);
  const olderCutoff = latestTime - olderDaysAgo * 86400 * 1000;
  const newerCutoff = latestTime - newerDaysAgo * 86400 * 1000;
  return rows.filter((row) => {
    const time = new Date(row.timestamp_utc || row.timestamp_local || 0).getTime();
    return Number.isFinite(time) && time >= olderCutoff && time < newerCutoff;
  });
}

function dteSpreadPoints(rows, contracts = state.config.contracts) {
  const points = [];
  contracts.forEach((contract) => {
    rows.forEach((row) => {
      const x = asNumber(row[`${contract.code}_dte`]);
      const y = asNumber(row[`${contract.code}_spread`]);
      if (x !== null && y !== null) {
        points.push({
          code: contract.code,
          color: contract.color,
          time: chartTimeHover(row),
          x,
          y,
        });
      }
    });
  });
  return points;
}

function contractFitModelsFromPoints(points, contracts = state.config.contracts) {
  return contracts.map((contract) => {
    const contractPoints = points
      .filter((point) => point.code === contract.code)
      .sort((left, right) => right.x - left.x);
    return {
      contract,
      points: contractPoints,
      model: linearRegression(contractPoints),
    };
  });
}

function averageContractFitModel(fitModels) {
  const validModels = fitModels
    .map((item) => item.model)
    .filter(Boolean);
  if (validModels.length === 0) return null;
  const slope =
    validModels.reduce((sum, model) => sum + model.slope_per_day, 0) /
    validModels.length;
  const intercept =
    validModels.reduce((sum, model) => sum + model.intercept, 0) /
    validModels.length;
  const r2 = validModels.reduce((sum, model) => sum + model.r2, 0) / validModels.length;
  const pointCount = validModels.reduce((sum, model) => sum + model.point_count, 0);
  return {
    method: "average_contract_fit",
    label: `Average Separate ${fairFitLookbackLabel()} Fair`,
    slope_per_day: slope,
    intercept,
    r2,
    point_count: pointCount,
    model_count: validModels.length,
    clamp_non_negative: true,
  };
}

function dynamic90FairModel() {
  const recentRows = rowsWithinDays(state.rows, FAIR_FIT_LOOKBACK_DAYS);
  const points = dteSpreadPoints(recentRows);
  return linearRegression(points);
}

function plotlyModebarConfig(filename) {
  return {
    responsive: true,
    displayModeBar: true,
    displaylogo: false,
    scrollZoom: true,
    doubleClick: "reset",
    toImageButtonOptions: {
      format: "png",
      filename,
      height: 900,
      width: 1400,
      scale: 2,
    },
    modeBarButtonsToRemove: ["select2d", "lasso2d"],
  };
}

function plotlyDarkLayout(element, yTitle, options = {}) {
  const compact =
    Boolean(options.compact) || element.classList.contains("compact-chart") || element.clientHeight <= 360;
  const xTitleText = options.xTitle === false ? "" : options.xTitle || "Date";
  const showXAxisTitle = Boolean(xTitleText) && (!compact || options.keepCompactXAxisTitle);
  const bottomMargin = compact ? 74 : 92;
  const hasXRange = options.xRangeMax !== undefined && options.xRangeMin !== undefined;
  return {
    plot_bgcolor: "#0f172a",
    paper_bgcolor: "rgba(0,0,0,0)",
    font: { color: "#cbd5e1", size: 11 },
    hovermode: options.hovermode || "closest",
    dragmode: options.dragmode || "pan",
    margin: { l: 62, r: 30, t: 18, b: bottomMargin },
    legend: {
      bgcolor: "rgba(15, 23, 42, 0.82)",
      bordercolor: "#334155",
      borderwidth: 1,
      font: { color: "#cbd5e1", size: compact ? 10 : 11 },
      orientation: "h",
      x: 0.5,
      y: compact ? -0.2 : -0.28,
      xanchor: "center",
      yanchor: "top",
      itemsizing: "constant",
      itemwidth: compact ? 30 : 36,
      tracegroupgap: compact ? 2 : 4,
      groupclick: "togglegroup",
    },
    xaxis: {
      title: {
        text: showXAxisTitle ? xTitleText : "",
        standoff: 12,
        font: { size: 11 },
      },
      autorange: hasXRange ? false : options.reverseX ? "reversed" : true,
      range: hasXRange ? [options.xRangeMax, options.xRangeMin] : undefined,
      gridcolor: "#334155",
      zerolinecolor: "#475569",
      tickcolor: "#94a3b8",
      tickfont: { size: 10 },
      fixedrange: false,
      tickangle: options.tickangle ?? 0,
      type: options.xType,
      tickmode: options.xTickvals && options.xTicktext ? "array" : undefined,
      tickvals: options.xTickvals,
      ticktext: options.xTicktext,
    },
    yaxis: {
      title: {
        text: yTitle,
        standoff: 10,
        font: { size: 11 },
      },
      gridcolor: "#334155",
      zerolinecolor: "#475569",
      tickcolor: "#94a3b8",
      tickfont: { size: 10 },
      fixedrange: false,
    },
  };
}

function renderPlotlyLineChart(id, selector, traces, yTitle, filename, options = {}) {
  destroyChart(id);
  const element = document.querySelector(selector);
  if (!element) return;
  if (!window.Plotly) {
    element.textContent = "Plotly is still loading. Reload the page if this chart stays blank.";
    return;
  }
  const layout = plotlyDarkLayout(element, yTitle, options);
  window.Plotly.newPlot(element, traces, layout, plotlyModebarConfig(filename));
  state.charts[id] = { type: "plotly", element };
}

function chartTimeValue(row) {
  return row.timestamp_utc || row.timestamp_local;
}

function chartTimeHover(row) {
  return shortTime(row.timestamp_local || row.timestamp_utc);
}

function lineGapMinutes() {
  const mapping = { M1: 30, M5: 90, M15: 90, H1: 180, D1: 4320 };
  return mapping[historyTimeframeName()] || 90;
}

function withLineGaps(x, y, customdata, maxGapMinutes = lineGapMinutes()) {
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) {
    return { x, y, customdata };
  }
  const hasCustomData = Array.isArray(customdata) && customdata.length === x.length;
  const nextX = [];
  const nextY = [];
  const nextCustomData = hasCustomData ? [] : customdata;
  let previousTime = null;

  x.forEach((value, index) => {
    const currentTime =
      typeof value === "string" ? new Date(value).getTime() : Number.NaN;
    if (
      previousTime !== null &&
      Number.isFinite(currentTime) &&
      currentTime - previousTime > maxGapMinutes * 60 * 1000
    ) {
      nextX.push(value);
      nextY.push(null);
      if (hasCustomData) nextCustomData.push(customdata[index]);
    }
    nextX.push(value);
    nextY.push(y[index]);
    if (hasCustomData) nextCustomData.push(customdata[index]);
    if (Number.isFinite(currentTime)) previousTime = currentTime;
  });

  return { x: nextX, y: nextY, customdata: nextCustomData };
}

function plotlyLineTrace(label, color, x, y, options = {}) {
  const prepared = options.keepGaps
    ? { x, y, customdata: options.customdata || null }
    : withLineGaps(x, y, options.customdata || null, options.maxGapMinutes || lineGapMinutes());
  return {
    x: prepared.x,
    y: prepared.y,
    customdata: prepared.customdata,
    name: label,
    mode: "lines",
    type: "scatter",
    connectgaps: false,
    opacity: options.opacity ?? 1,
    showlegend: options.showlegend ?? true,
    legendgroup: options.legendgroup,
    legendrank: options.legendrank,
    line: {
      color,
      width: options.width || 1.8,
      dash: typeof options.dash === "string" ? options.dash : options.dash ? "dash" : "solid",
    },
    hovertemplate:
      options.hovertemplate ||
      `${label}<br>Date: %{x}<br>Value: %{y:.2f}<extra></extra>`,
  };
}

function carryFairModel() {
  return state.config?.fair_value_cost_of_carry || {};
}

function contractCarryFairForValues(dte, spotPrice) {
  return fairSpreadForModel(carryFairModel(), dte, { spotPrice });
}

function contractCarryFairForRow(row, contract) {
  return contractCarryFairForValues(
    asNumber(row?.[`${contract.code}_dte`]),
    asNumber(row?.spot_price),
  );
}

function contractCarryEdgeForValues(spread, dte, spotPrice) {
  const fair = contractCarryFairForValues(dte, spotPrice);
  const actual = asNumber(spread);
  return actual === null || fair === null ? null : actual - fair;
}

function contractCarryEdgeForRow(row, contract) {
  return contractCarryEdgeForValues(
    asNumber(row?.[`${contract.code}_spread`]),
    asNumber(row?.[`${contract.code}_dte`]),
    asNumber(row?.spot_price),
  );
}

function pairActualSpreadForRow(row, pair) {
  const saved = asNumber(row?.[`${pair.code}_actual`]);
  if (saved !== null) return saved;
  const farPrice = asNumber(row?.[`${pair.far}_price`]);
  const nearPrice = asNumber(row?.[`${pair.near}_price`]);
  return farPrice !== null && nearPrice !== null ? farPrice - nearPrice : null;
}

function calendarCarryFairForRow(row, pair) {
  const spotPrice = asNumber(row?.spot_price);
  const nearFair = contractCarryFairForValues(asNumber(row?.[`${pair.near}_dte`]), spotPrice);
  const farFair = contractCarryFairForValues(asNumber(row?.[`${pair.far}_dte`]), spotPrice);
  if (nearFair === null || farFair === null) return null;
  return farFair - nearFair;
}

function calendarCarryEdgeForRow(row, pair) {
  const actual = pairActualSpreadForRow(row, pair);
  const fair = calendarCarryFairForRow(row, pair);
  return actual === null || fair === null ? null : actual - fair;
}

function contractCarryFairForSnapshot(snapshot, contract) {
  return contractCarryFairForValues(asNumber(contract?.dte), asNumber(snapshot?.spot?.price));
}

function contractCarryEdgeForSnapshot(snapshot, contract) {
  return contractCarryEdgeForValues(
    asNumber(contract?.spread),
    asNumber(contract?.dte),
    asNumber(snapshot?.spot?.price),
  );
}

function snapshotWithCarryCalculations(snapshot) {
  if (!snapshot || !state.config) return snapshot;
  const spotPrice = asNumber(snapshot.spot?.price);
  const contracts = (snapshot.contracts || []).map((contract) => {
    const fairSpread = contractCarryFairForSnapshot(snapshot, contract);
    const spread = asNumber(contract.spread);
    const fairPrice = spotPrice !== null && fairSpread !== null ? spotPrice + fairSpread : null;
    return {
      ...contract,
      fair_spread: fairSpread,
      fair_price: fairPrice,
      edge: spread !== null && fairSpread !== null ? spread - fairSpread : null,
    };
  });
  const contractBySnapshotCode = new Map(contracts.map((contract) => [contract.code, contract]));
  const pairs = (snapshot.pairs || state.pairs || []).map((pair) => {
    const near = contractBySnapshotCode.get(pair.near);
    const far = contractBySnapshotCode.get(pair.far);
    const savedActual = asNumber(pair.actual_spread);
    const farPrice = asNumber(far?.price);
    const nearPrice = asNumber(near?.price);
    const actual = savedActual !== null ? savedActual : farPrice !== null && nearPrice !== null ? farPrice - nearPrice : null;
    const fair =
      near?.fair_spread === null ||
      near?.fair_spread === undefined ||
      far?.fair_spread === null ||
      far?.fair_spread === undefined
        ? null
        : far.fair_spread - near.fair_spread;
    return {
      ...pair,
      actual_spread: actual,
      fair_spread: fair,
      edge: actual === null || fair === null ? null : actual - fair,
    };
  });
  return { ...snapshot, contracts, pairs };
}

function snapshotFromRow(row) {
  if (!row) return null;
  const contracts = state.config.contracts.map((contract) => {
    const code = contract.code;
    const dte = asNumber(row[`${code}_dte`]);
    const spread = asNumber(row[`${code}_spread`]);
    const fairSpread = contractCarryFairForRow(row, contract);
    const spotPrice = asNumber(row.spot_price);
    return {
      ...contract,
      price: asNumber(row[`${code}_price`]),
      source: row[`${code}_source`] || "-",
      updated_at: row[`${code}_updated_at`] || null,
      lag_minutes: asNumber(row[`${code}_lag_minutes`]),
      volume: asNumber(row[`${code}_volume`]),
      dte,
      spread,
      fair_spread: fairSpread,
      fair_price: spotPrice !== null && fairSpread !== null ? spotPrice + fairSpread : null,
      edge: spread !== null && fairSpread !== null ? spread - fairSpread : null,
    };
  });
  const pairs = state.pairs.map((pair) => ({
    ...pair,
    actual_spread: pairActualSpreadForRow(row, pair),
    fair_spread: calendarCarryFairForRow(row, pair),
    edge: calendarCarryEdgeForRow(row, pair),
  }));
  return {
    timestamp_local: row.timestamp_local,
    timestamp_utc: row.timestamp_utc,
    status: row.status || "ok",
    note: row.note || "",
    spot: {
      price: asNumber(row.spot_price),
      source: row.spot_source || "-",
      updated_at: row.spot_updated_at || null,
      lag_minutes: asNumber(row.spot_lag_minutes),
    },
    contracts,
    pairs,
    errors: [],
  };
}

function hasCompleteEdgeValues(row) {
  if (!row || !state.config) return false;
  const hasSpot = asNumber(row.spot_price) !== null;
  const hasContractEdges = state.config.contracts.every(
    (contract) =>
      asNumber(row[`${contract.code}_spread`]) !== null &&
      asNumber(row[`${contract.code}_dte`]) !== null,
  );
  const hasPairActuals = state.pairs.every((pair) => pairActualSpreadForRow(row, pair) !== null);
  return hasSpot && hasContractEdges && hasPairActuals;
}

function latestCompleteEdgeSnapshot() {
  const rows = [...(state.allRows.length ? state.allRows : state.rows)];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (hasCompleteEdgeValues(row)) {
      return snapshotWithCarryCalculations(snapshotFromRow(row));
    }
  }
  return null;
}

async function changeContractSymbol(currentCode) {
  const contract = contractByCode(currentCode);
  if (!contract) return;
  const nextSymbol = window.prompt(
    `New futures symbol for ${currentCode}\nExamples: GCEZ27, Z27, or CMX.GCEZ7`,
    contract.code,
  );
  if (nextSymbol === null) return;
  const symbol = nextSymbol.trim();
  if (!symbol) return;

  setStatus("", `Updating ${currentCode}`);
  try {
    const payload = await postJson("/api/contracts/update", {
      current_code: currentCode,
      symbol,
    });
    const updatedCode = payload.updated?.code || symbol.toUpperCase();
    await loadConfig();
    await loadCarryInputs();
    await loadTradingCosts();
    updateHistoryLabels();
    setStatus("", `Updated ${currentCode} to ${updatedCode}; syncing ${historyTimeframeName()}`);
    await backfillHistory();
    setStatus("ok", `Updated ${currentCode} to ${updatedCode}`);
  } catch (error) {
    setStatus("error", error.message);
    window.alert(error.message);
  }
}

function renderMarketStrip(snapshot) {
  const strip = document.querySelector("#marketStrip");
  if (!snapshot) {
    strip.innerHTML = "";
    return;
  }

  const spotCard = `
    <article class="metric">
      <div class="metric-head">
        <span class="metric-title">${spotLabel()}</span>
        <span>${snapshot.spot.source || "-"}</span>
      </div>
      <div class="metric-price">${money(snapshot.spot.price)}</div>
      <div class="metric-grid">
        <div class="metric-mini"><span>Updated</span><strong>${shortTime(snapshot.spot.updated_at)}</strong></div>
        <div class="metric-mini"><span>Workbook</span><strong>${state.rows.length}</strong></div>
        <div class="metric-mini"><span>Unit</span><strong>USD/oz</strong></div>
        <div class="metric-mini"><span>Lag</span><strong class="${lagClass(snapshot.spot.lag_minutes)}">${lagText(snapshot.spot.lag_minutes)}</strong></div>
      </div>
    </article>`;

  const contractCards = snapshot.contracts
    .map((contract) => {
      return `
      <article class="metric" style="border-color:${contract.color}55">
        <div class="metric-head">
          <span class="metric-title">${contract.code}</span>
          <span>${contract.dte ?? "-"} DTE</span>
        </div>
        <button
          type="button"
          class="metric-symbol-button"
          data-contract-symbol="${contract.code}"
          title="Change futures symbol for this slot"
        >
          <span>Symbol</span>
          <strong>${contract.mt5_symbol || contract.code}</strong>
        </button>
        <div class="metric-price">${money(contract.price)}</div>
        <div class="metric-grid">
          <div class="metric-mini"><span>Spread</span><strong>${money(contract.spread)}</strong></div>
          <div class="metric-mini"><span>Carry Fair</span><strong>${money(contract.fair_spread)}</strong></div>
          <div class="metric-mini"><span>Edge</span><strong class="${edgeClass(contract.edge)}">${signed(contract.edge)}</strong></div>
          <div class="metric-mini"><span>Lag</span><strong class="${lagClass(contract.lag_minutes)}">${lagText(contract.lag_minutes)}</strong></div>
        </div>
      </article>`;
    })
    .join("");

  strip.innerHTML = spotCard + contractCards;
  strip.querySelectorAll("[data-contract-symbol]").forEach((button) => {
    button.addEventListener("click", () => changeContractSymbol(button.dataset.contractSymbol));
  });

  document.querySelector("#latestStamp").textContent = `Saved ${shortTime(snapshot.timestamp_local)}`;
  const status = snapshot.status || "ok";
  const isSyncedHistory = String(snapshot.note || "") === historyBackfillNote();
  const label =
    status === "ok" && isSyncedHistory
      ? `MT5 ${historyTimeframeName()} synced`
      : status === "ok"
        ? "Live polling"
      : status === "stale"
        ? "Source stale"
        : status === "partial"
          ? "Partial data"
          : "Data error";
  setStatus(status, label);
}

function renderBasisReturnForecast(snapshot) {
  const grid = document.querySelector("#basisReturnGrid");
  const summary = document.querySelector("#basisReturnSummary");
  if (!grid || !summary) return;

  if (!snapshot || asNumber(snapshot.spot?.price) === null) {
    grid.innerHTML = "";
    summary.textContent = "Need spot and futures data";
    return;
  }

  const contracts = sortContractsFarToNear(snapshot.contracts);
  const rows = contracts.map((contract) => {
    const result = convergenceReturnForContract(contract, snapshot.spot.price);
    return { contract, ...result };
  });
  const best = rows.reduce(
    (currentBest, row) =>
      asNumber(row.grossPercent) !== null &&
      (!currentBest || Math.abs(row.grossPercent) > Math.abs(currentBest.grossPercent))
        ? row
        : currentBest,
    null,
  );

  summary.textContent = best
    ? `${spotLabel()} ${money(snapshot.spot.price)} | Best ${best.contract.code}: ${money(best.spread)} USD/oz = ${percent(best.grossPercent)} to zero`
    : `${spotLabel()} ${money(snapshot.spot.price)} | Gross convergence return if spread moves to 0`;

  grid.innerHTML = rows
    .map((row) => {
      const positiveClass = asNumber(row.grossPercent) >= 0 ? "positive" : "negative";
      return `
        <article class="return-card gross-return-card compact-return-card" style="border-color:${row.contract.color}55">
          <div class="compact-return-code">
            <strong>${row.contract.code}</strong>
            <span>${row.dte === null ? "-" : `${money(row.dte)} DTE`}</span>
          </div>
          <div class="compact-return-value">
            <strong class="return-percent ${positiveClass}">${percent(row.grossPercent)}</strong>
            <span>Return to zero</span>
          </div>
          <div class="compact-return-metrics">
            <span><em>Gain / oz</em><strong>${money(row.spread)}</strong></span>
            <span><em>Ann.</em><strong>${percent(row.annualizedPercent)}</strong></span>
          </div>
        </article>`;
    })
    .join("");
}

function inputNumberValue(value, digits = 4) {
  const numeric = asNumber(value);
  if (numeric === null) return "";
  return String(Number(numeric.toFixed(digits)));
}

function syncBasisNetCostControls() {
  const controls = {
    swap: document.querySelector("#netSwapRateInput"),
    spotCommission: document.querySelector("#netSpotCommissionInput"),
    futuresCommission: document.querySelector("#netFuturesCommissionInput"),
    contractSize: document.querySelector("#netContractSizeInput"),
    spotMargin: document.querySelector("#netSpotMarginInput"),
    futuresMargin: document.querySelector("#netFuturesMarginInput"),
  };
  if (
    !controls.swap ||
    !controls.spotCommission ||
    !controls.futuresCommission ||
    !controls.contractSize ||
    !controls.spotMargin ||
    !controls.futuresMargin
  ) {
    return;
  }

  const settings = tradingCostSettings();
  controls.swap.value = inputNumberValue(annualRateFraction(settings.spot_swap_rate) * 100, 4);
  controls.spotCommission.value = inputNumberValue(settings.spot_commission_per_oz_per_side, 4);
  controls.futuresCommission.value = inputNumberValue(settings.futures_commission_per_oz_per_side, 4);
  controls.contractSize.value = inputNumberValue(settings.contract_size_oz, 4);
  controls.spotMargin.value = inputNumberValue(settings.spot_margin, 2);
  controls.futuresMargin.value = inputNumberValue(settings.futures_margin ?? defaultFuturesMargin(), 2);
  syncNetPercentBasisTabs();
}

function setupBasisNetCostControls() {
  const controls = {
    swap: document.querySelector("#netSwapRateInput"),
    spotCommission: document.querySelector("#netSpotCommissionInput"),
    futuresCommission: document.querySelector("#netFuturesCommissionInput"),
    contractSize: document.querySelector("#netContractSizeInput"),
    spotMargin: document.querySelector("#netSpotMarginInput"),
    futuresMargin: document.querySelector("#netFuturesMarginInput"),
    save: document.querySelector("#netCostSaveButton"),
    status: document.querySelector("#netCostSaveStatus"),
    toggle: document.querySelector("#netCostToggleButton"),
    basisButtons: Array.from(document.querySelectorAll("[data-net-basis]")),
  };
  if (
    !controls.swap ||
    !controls.spotCommission ||
    !controls.futuresCommission ||
    !controls.contractSize ||
    !controls.spotMargin ||
    !controls.futuresMargin ||
    !controls.save ||
    !controls.toggle ||
    !controls.basisButtons.length
  ) {
    return;
  }

  controls.toggle.addEventListener("click", () => {
    state.netCostControlsOpen = !state.netCostControlsOpen;
    saveNetCostControlsState();
    syncNetCostControlsVisibility();
    if (window.lucide) window.lucide.createIcons();
  });
  const update = async () => {
    state.tradingCostOverrides = {
      swapRatePercent: asNumber(controls.swap.value),
      spotCommissionPerSide: asNumber(controls.spotCommission.value),
      futuresCommissionPerSide: asNumber(controls.futuresCommission.value),
      contractSizeOz: asNumber(controls.contractSize.value),
      spotMargin: asNumber(controls.spotMargin.value),
      futuresMargin: asNumber(controls.futuresMargin.value),
      percentBasis: currentNetPercentBasis(),
    };
    saveTradingCostOverrides();
    if (controls.status) controls.status.textContent = "Saving...";
    controls.save.disabled = true;
    try {
      const payload = {
        spot_swap_rate:
          state.tradingCostOverrides.swapRatePercent === null
            ? null
            : state.tradingCostOverrides.swapRatePercent / 100,
        spot_commission_per_oz_per_side: state.tradingCostOverrides.spotCommissionPerSide,
        futures_commission_per_oz_per_side: state.tradingCostOverrides.futuresCommissionPerSide,
        contract_size_oz: state.tradingCostOverrides.contractSizeOz,
        spot_margin: state.tradingCostOverrides.spotMargin,
        futures_margin: state.tradingCostOverrides.futuresMargin,
        percent_basis: state.tradingCostOverrides.percentBasis,
      };
      const response = await postJson("/api/trading-costs/update", payload);
      if (response.config) state.config = response.config;
      if (response.trading_costs) {
        state.tradingCosts = {
          ...(state.tradingCosts || {}),
          config: response.trading_costs,
        };
      }
      renderAll();
      if (controls.status) controls.status.textContent = "Saved";
    } catch (error) {
      renderAll();
      if (controls.status) controls.status.textContent = "Local only";
      setStatus("error", `Cost save failed: ${error.message}`);
    } finally {
      controls.save.disabled = false;
    }
  };
  const markDirty = () => {
    if (controls.status) controls.status.textContent = "Unsaved";
  };

  controls.save.addEventListener("click", update);
  controls.swap.addEventListener("input", markDirty);
  controls.spotCommission.addEventListener("input", markDirty);
  controls.futuresCommission.addEventListener("input", markDirty);
  controls.contractSize.addEventListener("input", markDirty);
  controls.spotMargin.addEventListener("input", markDirty);
  controls.futuresMargin.addEventListener("input", markDirty);
  controls.basisButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const nextBasis = button.dataset.netBasis === "margin" ? "margin" : "value";
      if (currentNetPercentBasis() === nextBasis) return;
      state.tradingCostOverrides.percentBasis = nextBasis;
      saveTradingCostOverrides();
      syncNetPercentBasisTabs();
      renderAll();
      update();
    });
  });
  syncNetCostControlsVisibility();
  syncNetPercentBasisTabs();
}

function setupSpotFuturesTechControls() {
  const symbolTabs = document.querySelector("#spotFuturesTechSymbolTabs");
  const timeframeButtons = Array.from(document.querySelectorAll("[data-spot-tech-tf]"));
  if (!symbolTabs || timeframeButtons.length === 0) return;

  symbolTabs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-spot-tech-symbol]");
    if (!button || !symbolTabs.contains(button)) return;
    if (state.spotFuturesTechContractCode === button.dataset.spotTechSymbol) return;
    state.spotFuturesTechContractCode = button.dataset.spotTechSymbol;
    saveSpotFuturesTechState();
    renderAll();
  });

  timeframeButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const nextTimeframe = button.dataset.spotTechTf;
      if (
        state.spotFuturesTechTimeframe === nextTimeframe ||
        !SPOT_FUTURES_TECH_TIMEFRAMES.some((item) => item.value === nextTimeframe)
      ) {
        return;
      }
      state.spotFuturesTechTimeframe = nextTimeframe;
      saveSpotFuturesTechState();
      renderAll();
    });
  });
}

function renderBasisNetReturnForecast(snapshot) {
  const grid = document.querySelector("#basisNetReturnGrid");
  const summary = document.querySelector("#basisNetReturnSummary");
  if (!grid || !summary) return;

  if (!snapshot || asNumber(snapshot.spot?.price) === null) {
    grid.innerHTML = "";
    summary.textContent = "Need spot and futures data";
    return;
  }

  const settings = tradingCostSettings();
  const spotLegs = asNumber(settings.spot_legs) ?? 2;
  const futuresLegs = asNumber(settings.futures_legs) ?? 2;
  const baseLabel = returnBaseLabel(settings);
  const rows = sortContractsFarToNear(snapshot.contracts).map((contract) => {
    const result = netConvergenceReturnForContract(contract, snapshot.spot.price);
    return { contract, ...result };
  });
  const best = rows.reduce(
    (currentBest, row) =>
      asNumber(row.netPercent) !== null &&
      (!currentBest || Math.abs(row.netPercent) > Math.abs(currentBest.netPercent))
        ? row
        : currentBest,
    null,
  );

  summary.textContent = best
    ? `${best.contract.code}: total net ${money(best.totalNetGain)} USD = ${percent(best.netPercent)} of ${baseLabel} after ${percent(best.swapRate * 100)} swap/year and ${spotLegs + futuresLegs} commission legs`
    : `After ${percent(annualRateFraction(settings.spot_swap_rate) * 100)} spot swap/year and ${spotLegs + futuresLegs} commission legs`;

  grid.innerHTML = rows
    .map((row) => {
      const positiveClass = asNumber(row.netPercent) >= 0 ? "positive" : "negative";
      return `
        <article class="return-card" style="border-color:${row.contract.color}55">
          <div class="return-card-head">
            <strong>${row.contract.code}</strong>
            <span>${row.dte === null ? "-" : `${money(row.dte)} DTE`}</span>
          </div>
          <div class="return-percent ${positiveClass}">${percent(row.netPercent)}</div>
          <div class="return-grid-mini">
            <div class="return-mini"><span>Total net</span><strong>${money(row.totalNetGain)}</strong></div>
            <div class="return-mini"><span>Gross total</span><strong>${money(row.totalGrossGain)}</strong></div>
            <div class="return-mini"><span>Rolling Cost</span><strong>${money(row.totalCostAmount)}</strong></div>
            <div class="return-mini"><span>Comm total</span><strong>${money(row.commissionCostAmount)}</strong></div>
            <div class="return-mini"><span>${baseLabel} base</span><strong>${money(row.percentBase)}</strong></div>
            <div class="return-mini"><span>Contract oz</span><strong>${money(row.contractSizeOz)}</strong></div>
            <div class="return-mini"><span>Annualized</span><strong>${percent(row.netAnnualizedPercent)}</strong></div>
          </div>
        </article>`;
    })
    .join("");
}

function renderCarryInputs(snapshot) {
  const grid = document.querySelector("#carryInputGrid");
  const summary = document.querySelector("#carryInputSummary");
  if (!grid || !summary) return;

  const payload = state.carryInputs;
  const model = state.config?.fair_value_cost_of_carry || {};
  const treasury = payload?.treasury;
  const curve = Array.isArray(model.risk_free_curve) ? model.risk_free_curve : [];
  const curveRange =
    curve.length > 0
      ? `${ratePercent(curve[0].rate)} - ${ratePercent(curve[curve.length - 1].rate)}`
      : ratePercent(model.risk_free_rate);

  summary.textContent = treasury
    ? `Treasury curve ${shortDate(treasury.as_of)}; other carry inputs include researched source notes`
    : "Treasury feed unavailable; using config fallback and researched carry assumptions";

  const latestContracts = sortContractsFarToNear(snapshot?.contracts || []);
  const componentCards = (payload?.components || [])
    .map((component) => {
      const isRiskFree = component.key === "risk_free_rate";
      const mode = component.mode || model?.[`${component.key}_mode`] || "manual";
      const sourceAvailable = component.source_available !== false;
      const value = isRiskFree && curve.length > 0 ? curveRange : ratePercent(component.rate);
      const source = renderExternalLink(component.source, component.source_url);
      const sourceRateText = isRiskFree
        ? "Treasury curve by DTE"
        : component.source_rate === null || component.source_rate === undefined
          ? "No numeric source"
          : ratePercent(component.source_rate);
      const modeControls = `
        <div class="carry-control" data-carry-control="${component.key}">
          <div class="carry-mode-tabs" aria-label="${escapeHtml(component.label)} input mode">
            <button
              type="button"
              data-carry-mode="${component.key}:source"
              aria-pressed="${mode === "source" ? "true" : "false"}"
              ${sourceAvailable ? "" : "disabled"}
            >Source</button>
            <button
              type="button"
              data-carry-mode="${component.key}:manual"
              aria-pressed="${mode === "manual" ? "true" : "false"}"
            >Manual</button>
          </div>
          <label class="carry-manual-field">
            <span>Manual %/yr</span>
            <input
              type="number"
              step="0.0001"
              inputmode="decimal"
              data-carry-rate-input="${component.key}"
              value="${carryRateInputValue(component.manual_rate ?? component.rate)}"
              ${mode === "manual" ? "" : "disabled"}
            />
          </label>
          <div class="carry-control-note">
            Using ${carryModeLabel(mode)} | Source ${escapeHtml(sourceRateText)}
          </div>
        </div>`;
      const benchmark = component.benchmark?.rate
        ? `<div class="carry-benchmark">
            <span>${escapeHtml(component.benchmark.label || "Benchmark")}</span>
            <strong>${ratePercent(component.benchmark.rate)}</strong>
            <em>${escapeHtml(component.benchmark.note || "")}</em>
          </div>`
        : "";
      const references = Array.isArray(component.references)
        ? component.references
            .slice(0, 4)
            .map((reference) => renderExternalLink(reference.label, reference.url))
            .join("")
        : "";
      const riskFreeUsedRates =
        isRiskFree && latestContracts.length
          ? `<div class="carry-benchmark">
              <span>Used by current contracts</span>
              <div class="carry-chip-row carry-chip-row-tight">
                ${latestContracts
                  .map(
                    (contract) =>
                      `<span class="carry-chip"><b>${escapeHtml(contract.code)}</b>${ratePercent(riskFreeRateForDte(model, contract.dte))}</span>`,
                  )
                  .join("")}
              </div>
              <em>Interpolated from the Treasury curve by each contract's DTE; the headline is the full curve range.</em>
            </div>`
          : "";
      return `
        <article class="carry-card">
          <div class="carry-card-head">
            <strong>${escapeHtml(component.label)}</strong>
            <span class="carry-source ${component.status || "manual"}">${component.status || "manual"}</span>
          </div>
          <div class="carry-value">${value}</div>
          ${modeControls}
          <div class="carry-note">${source}${component.as_of ? ` | ${shortDate(component.as_of)}` : ""}</div>
          <div class="carry-note">${escapeHtml(component.note || "")}</div>
          ${riskFreeUsedRates}
          ${benchmark}
          ${references ? `<div class="carry-ref-row">${references}</div>` : ""}
        </article>`;
    })
    .join("");

  const saveControls = `
    <article class="carry-card carry-card-wide carry-save-card">
      <div class="carry-save-row">
        <div>
          <strong>Carry Input Mode</strong>
          <span>Choose Source or Manual per input, then save to config.json.</span>
        </div>
        <div class="cost-save">
          <button id="carryInputSaveButton" class="icon-button" type="button" title="Save carry fair inputs">
            <i data-lucide="save"></i>
            <span>Save</span>
          </button>
          <span id="carryInputSaveStatus">Saved</span>
        </div>
      </div>
    </article>`;

  const tenorCards = curve.length
    ? `
      <article class="carry-card carry-card-wide">
        <div class="carry-card-head">
          <strong>U.S. Treasury Curve</strong>
          <span>${shortDate(treasury?.as_of)}</span>
        </div>
        <div class="carry-chip-row">
          ${curve
            .map(
              (point) =>
                `<span class="carry-chip"><b>${point.tenor}</b>${ratePercent(point.rate)}</span>`,
            )
            .join("")}
        </div>
      </article>`
    : "";

  const contractRates = latestContracts.length
    ? `
      <article class="carry-card carry-card-wide">
        <div class="carry-card-head">
          <strong>Net Carry Rate by Contract</strong>
          <span>Risk-free + storage + insurance - lease - convenience</span>
        </div>
        <div class="carry-contract-grid">
          ${latestContracts
            .map((contract) => {
              const riskFree = riskFreeRateForDte(model, contract.dte);
              const netRate = costOfCarryNetRate(model, contract.dte);
              return `
                <div class="carry-contract-row">
                  <strong>${contract.code}</strong>
                  <span>${contract.dte === null ? "-" : `${money(contract.dte)} DTE`}</span>
                  <span>RF ${ratePercent(riskFree)}</span>
                  <span>Net ${ratePercent(netRate)}</span>
                </div>`;
            })
            .join("")}
        </div>
      </article>`
    : "";

  const researchSources = Array.isArray(payload?.references)
    ? `
      <article class="carry-card carry-card-wide">
        <div class="carry-card-head">
          <strong>Research Sources</strong>
          <span>${payload.researched_at ? `Checked ${shortDate(payload.researched_at)}` : "Source links"}</span>
        </div>
        <div class="carry-source-list">
          ${payload.references
            .map(
              (reference) => `
                <div>
                  <span>${escapeHtml(reference.topic || "source")}</span>
                  ${renderExternalLink(reference.label, reference.url)}
                </div>`,
            )
            .join("")}
        </div>
      </article>`
    : "";

  grid.innerHTML =
    componentCards ||
    tenorCards ||
    contractRates ||
    researchSources
      ? componentCards + saveControls + tenorCards + contractRates + researchSources
      : `<article class="carry-card"><div class="carry-note">Carry inputs unavailable</div></article>`;
  syncCarryInputsVisibility();
}

function markCarryInputsDirty() {
  const status = document.querySelector("#carryInputSaveStatus");
  if (status) status.textContent = "Unsaved";
}

function setCarryControlMode(control, mode) {
  control.querySelectorAll("[data-carry-mode]").forEach((button) => {
    const buttonMode = String(button.dataset.carryMode || "").split(":")[1];
    button.setAttribute("aria-pressed", buttonMode === mode ? "true" : "false");
  });
  const input = control.querySelector("[data-carry-rate-input]");
  if (input) input.disabled = mode !== "manual";
  const note = control.querySelector(".carry-control-note");
  if (note) {
    const sourceText = note.textContent.split("| Source ")[1] || "";
    note.textContent = `Using ${carryModeLabel(mode)} | Source ${sourceText}`;
  }
}

function collectCarryInputPayload() {
  const payload = {};
  document.querySelectorAll("[data-carry-control]").forEach((control) => {
    const key = control.dataset.carryControl;
    const activeModeButton = control.querySelector("[data-carry-mode][aria-pressed='true']");
    const mode = String(activeModeButton?.dataset.carryMode || "").split(":")[1] || "manual";
    const input = control.querySelector("[data-carry-rate-input]");
    const percentValue = asNumber(input?.value);
    if (percentValue === null) {
      throw new Error(`Manual rate is required for ${key}`);
    }
    payload[`${key}_mode`] = mode;
    payload[key] = percentValue / 100;
  });
  return payload;
}

async function saveCarryInputSettings() {
  const button = document.querySelector("#carryInputSaveButton");
  const status = document.querySelector("#carryInputSaveStatus");
  if (!button) return;
  let payload;
  try {
    payload = collectCarryInputPayload();
  } catch (error) {
    if (status) status.textContent = "Check inputs";
    setStatus("error", error.message);
    return;
  }

  button.disabled = true;
  if (status) status.textContent = "Saving...";
  try {
    const response = await postJson("/api/carry-inputs/update", payload);
    if (response.config) state.config = response.config;
    if (response.carry_inputs) state.carryInputs = response.carry_inputs;
    if (state.carryInputs?.model && state.config?.fair_value_cost_of_carry) {
      state.config.fair_value_cost_of_carry = {
        ...state.config.fair_value_cost_of_carry,
        ...state.carryInputs.model,
      };
    }
    renderAll();
    const nextStatus = document.querySelector("#carryInputSaveStatus");
    if (nextStatus) nextStatus.textContent = "Saved";
    setStatus("ok", "Carry inputs saved");
  } catch (error) {
    if (status) status.textContent = "Save failed";
    setStatus("error", `Carry save failed: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function setupCarryInputControls() {
  const grid = document.querySelector("#carryInputGrid");
  if (!grid) return;
  grid.addEventListener("click", (event) => {
    const modeButton = event.target.closest("[data-carry-mode]");
    if (modeButton && grid.contains(modeButton)) {
      const [key, mode] = String(modeButton.dataset.carryMode || "").split(":");
      if (!key || (mode !== "source" && mode !== "manual")) return;
      const control = modeButton.closest("[data-carry-control]");
      if (!control) return;
      setCarryControlMode(control, mode);
      markCarryInputsDirty();
      return;
    }
    const saveButton = event.target.closest("#carryInputSaveButton");
    if (saveButton && grid.contains(saveButton)) saveCarryInputSettings();
  });
  grid.addEventListener("input", (event) => {
    if (event.target.matches("[data-carry-rate-input]")) markCarryInputsDirty();
  });
}

function spotFuturesSdBandData(rows, contracts) {
  const stats = [];
  const traces = [];
  contracts.forEach((contract) => {
    const spreadValues = rows.map((row) => asNumber(row[`${contract.code}_spread`]));
    const fairValues = rows.map((row) => contractFairForMode(row, contract, "dynamic"));
    const deviations = spreadValues.map((spread, index) => {
      const fair = fairValues[index];
      return spread === null || fair === null ? null : spread - fair;
    });
    const sdValues = rollingStdDev(
      deviations,
      SPOT_FUTURES_SD_WINDOW_ROWS,
      SPOT_FUTURES_SD_MIN_ROWS,
    );
    const points = rows.map((row, index) => {
      const spread = spreadValues[index];
      const fair = fairValues[index];
      const deviation = deviations[index];
      const sd = sdValues[index];
      const dte = asNumber(row[`${contract.code}_dte`]);
      const twoSd = sd === null ? null : sd * 2;
      const threeSd = sd === null ? null : sd * 3;
      let status = "SD pending";
      if (sd !== null && sd > 0 && deviation !== null) {
        const absDeviation = Math.abs(deviation);
        if (absDeviation >= threeSd) {
          status = deviation > 0 ? "above +3SD" : "below -3SD";
        } else if (absDeviation >= twoSd) {
          status = deviation > 0 ? "above +2SD" : "below -2SD";
        } else {
          status = "inside +/-2SD";
        }
      }
      return {
        code: contract.code,
        dte,
        spread,
        fair,
        deviation,
        sd,
        twoSd,
        threeSd,
        upper2: fair === null || sd === null ? null : fair + 2 * sd,
        lower2: fair === null || sd === null ? null : fair - 2 * sd,
        upper3: fair === null || sd === null ? null : fair + 3 * sd,
        lower3: fair === null || sd === null ? null : fair - 3 * sd,
        sdDistance: sd !== null && sd > 0 && deviation !== null ? deviation / sd : null,
        status,
        time: chartTimeHover(row),
      };
    });

    const latest = latestNumericPoint(points, "sdDistance");
    if (latest) stats.push(latest);
    const bandPoints = points
      .filter((point) => point.dte !== null && point.sd !== null && point.fair !== null)
      .sort((left, right) => right.dte - left.dte);
    const pointDetails = bandPoints.map(
      (point) =>
        `${point.time}<br>${contract.code} Dynamic Fair ${money(point.fair)} / Dev ${signed(point.deviation)} USD/oz<br>SD ${money(point.sd)} / 2SD ${money(point.twoSd)} / 3SD ${money(point.threeSd)}<br>${point.status}`,
    );
    const bandTrace = (label, field, dash, width, opacity) =>
      plotlyLineTrace(label, contract.color, bandPoints.map((point) => point.dte), bandPoints.map((point) => point[field]), {
        keepGaps: true,
        dash,
        width,
        opacity,
        showlegend: false,
        legendgroup: contract.code,
        customdata: pointDetails,
        hovertemplate: `${label}<br>DTE: %{x:.3f}<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      });
    traces.push(
      bandTrace(`${contract.code} +2SD`, "upper2", "dashdot", 0.9, 0.42),
      bandTrace(`${contract.code} -2SD`, "lower2", "dashdot", 0.9, 0.42),
      bandTrace(`${contract.code} +3SD`, "upper3", "dot", 0.8, 0.28),
      bandTrace(`${contract.code} -3SD`, "lower3", "dot", 0.8, 0.28),
    );
  });
  return {
    traces,
    strongestSignal: stats.reduce(
      (best, item) => (!best || Math.abs(item.sdDistance) > Math.abs(best.sdDistance) ? item : best),
      null,
    ),
  };
}

function renderDteChart(snapshot) {
  destroyChart("dte");
  if (!snapshot) return;
  const analysis = state.dteAnalysis;
  const analysisTraces = analysis?.traces || [];
  const selectedCodeSet = new Set(selectedContracts().map((contract) => contract.code));
  const activeAnalysisTraces = analysisTraces.filter((trace) =>
    selectedCodeSet.has(contractCodeFromAnalysisTrace(trace)),
  );
  const hasAnalysis = activeAnalysisTraces.length > 0;
  const actualDatasets = hasAnalysis ? activeAnalysisTraces.map((trace) => {
    const points = trace.points || [];
    const pointDetails = points.map((point) => point.timestamp_utc);
    const code = contractCodeFromAnalysisTrace(trace);
    return {
      x: points.map((point) => point.x),
      y: points.map((point) => point.y),
      customdata: pointDetails,
      name: trace.label,
      mode: "lines",
      type: "scatter",
      legendgroup: code,
      legendrank: contractLegendRank(code),
      line: { color: trace.color, width: 1.5 },
      hovertemplate: `${trace.label}<br>DTE: %{x:.3f}<br>Spread: %{y:.2f}<br>%{customdata}<extra></extra>`,
    };
  }) : selectedContracts().map((contract) => {
    const points = state.rows
      .map((row) => {
        const dte = asNumber(row[`${contract.code}_dte`]);
        const spread = asNumber(row[`${contract.code}_spread`]);
        if (dte === null || spread === null) return null;
        return {
          x: dte,
          y: spread,
          detail: row.timestamp_local,
        };
      })
      .filter(Boolean);
    return {
      x: points.map((point) => point.x),
      y: points.map((point) => point.y),
      customdata: points.map((point) => point.detail),
      name: chartContractLabel(contract),
      mode: "lines",
      type: "scatter",
      legendgroup: contract.code,
      legendrank: contractLegendRank(contract.code),
      line: { color: contract.color, width: 1.5 },
      hovertemplate: `${chartContractLabel(contract)}<br>DTE: %{x:.3f}<br>Spread: %{y:.2f}<br>%{customdata}<extra></extra>`,
    };
  });

  const allDtes = actualDatasets.flatMap((dataset) => dataset.x);
  if (allDtes.length === 0) {
    snapshot.contracts.filter((contract) => selectedCodeSet.has(contract.code)).forEach((contract) => {
      if (contract.dte !== null && contract.spread !== null) {
        const dataset = actualDatasets.find((item) => item.name === chartContractLabel(contract));
        if (dataset) {
          dataset.x.push(contract.dte);
          dataset.y.push(contract.spread);
          dataset.customdata.push(snapshot.timestamp_local);
        }
        allDtes.push(contract.dte);
      }
    });
  }
  const minDte = Math.min(...allDtes);
  const maxDte = Math.max(...allDtes);
  const fairStep = Math.max(1, Math.round(maxDte / 80));
  const carryFair = state.config.fair_value_cost_of_carry;
  const fairContext = { spotPrice: snapshot.spot.price };
  const dynamicFairData = fairCurveData(
    analysis?.regression || state.config.fair_value_market_fit,
    0,
    maxDte,
    fairStep,
  );
  const carryFairData = fairCurveData(carryFair, 0, maxDte, fairStep, fairContext);
  const fairDatasets = [];
  if (dynamicFairData.length > 0) {
    fairDatasets.push({
      x: dynamicFairData.map((point) => point.x),
      y: dynamicFairData.map((point) => point.y),
      name: "Dynamic Fair",
      mode: "lines",
      type: "scatter",
      legendgroup: "dynamicFair",
      legendrank: 80,
      line: { color: "#facc15", width: 1.6, dash: "dash" },
      hovertemplate: "Dynamic Fair<br>DTE: %{x:.3f}<br>Fair: %{y:.2f}<extra></extra>",
    });
  }
  if (carryFairData.length > 0) {
    fairDatasets.push({
      x: carryFairData.map((point) => point.x),
      y: carryFairData.map((point) => point.y),
      name: "Carry Fair",
      mode: "lines",
      type: "scatter",
      legendgroup: "carryFair",
      legendrank: 90,
      line: { color: "#f472b6", width: 1.6, dash: "dashdot" },
      hovertemplate: "Fair Carry<br>DTE: %{x:.3f}<br>Fair: %{y:.2f}<extra></extra>",
    });
  }
  const sdBandData =
    state.rows.length >= 2
      ? spotFuturesSdBandData(state.rows, selectedContracts())
      : { traces: [], strongestSignal: null };
  const latestStamp = document.querySelector("#latestStamp");
  if (latestStamp) {
    const signal = sdBandData.strongestSignal;
    latestStamp.textContent = signal
      ? `Saved ${shortTime(snapshot.timestamp_local)} | SD: ${signal.code} ${signed(signal.deviation)} USD/oz, ${signal.status}`
      : `Saved ${shortTime(snapshot.timestamp_local)} | Dynamic fair with +/-2SD and +/-3SD`;
  }

  const element = document.querySelector("#dteChart");
  const compactDte = element.classList.contains("compact-chart") || element.clientHeight <= 360;
  const legendY = compactDte ? -0.24 : -0.26;
  const showDteXAxisTitle = true;
  const layout = {
    plot_bgcolor: "#0f172a",
    paper_bgcolor: "rgba(0,0,0,0)",
    font: { color: "#cbd5e1", size: 11 },
    hovermode: "closest",
    dragmode: "pan",
    margin: { l: 62, r: 28, t: 18, b: compactDte ? 94 : 104 },
    legend: {
      bgcolor: "rgba(15, 23, 42, 0.82)",
      bordercolor: "#334155",
      borderwidth: 1,
      font: { color: "#cbd5e1", size: compactDte ? 10 : 11 },
      orientation: "h",
      x: 0.5,
      y: legendY,
      xanchor: "center",
      yanchor: "top",
      itemsizing: "constant",
      itemwidth: compactDte ? 42 : 48,
      tracegroupgap: compactDte ? 8 : 10,
      traceorder: "normal",
      groupclick: "togglegroup",
    },
    xaxis: {
      title: {
        text: showDteXAxisTitle ? "Days to Expiration" : "",
        standoff: 12,
        font: { size: 11 },
      },
      autorange: false,
      range: [maxDte, 0],
      gridcolor: "#334155",
      zerolinecolor: "#475569",
      tickcolor: "#94a3b8",
      tickfont: { size: 10 },
      fixedrange: false,
    },
    yaxis: {
      title: {
        text: `Spread (CMX - ${spotLabel()})`,
        standoff: 10,
        font: { size: 11 },
      },
      gridcolor: "#334155",
      zerolinecolor: "#475569",
      tickcolor: "#94a3b8",
      tickfont: { size: 10 },
      fixedrange: false,
    },
  };
  const config = plotlyModebarConfig("arbitrage-gold-dte-analysis");

  if (window.Plotly) {
    window.Plotly.newPlot(element, [...actualDatasets, ...fairDatasets, ...sdBandData.traces], layout, config);
    state.charts.dte = { type: "plotly", element };
  } else {
    element.textContent = "Plotly is still loading. Reload the page if this chart stays blank.";
  }
}

function renderSeparateContract30Charts() {
  const activeContracts = selectedContracts();
  const activeCodes = new Set(activeContracts.map((contract) => contract.code));
  state.config.contracts.forEach((contract) => {
    const panel = document.querySelector(`[data-contract-panel="${contract.code}"]`);
    if (panel) panel.hidden = !activeCodes.has(contract.code);
    if (!activeCodes.has(contract.code)) destroyChart(`contract30${contract.code}`);
  });
  const recentRows = rowsWithinDays(state.rows, FAIR_FIT_LOOKBACK_DAYS);
  const allPoints = dteSpreadPoints(recentRows, activeContracts);
  const contractFits = contractFitModelsFromPoints(allPoints, activeContracts);

  contractFits.forEach(({ contract, points, model }) => {
    const chartId = `contract30${contract.code}`;
    const summary = document.querySelector(`#${chartId}Summary`);
    const selector = `#${chartId}Chart`;
    destroyChart(chartId);

    if (points.length < 2) {
      if (summary) summary.textContent = `${contract.code}: need at least 2 points`;
      return;
    }

    if (!model) {
      if (summary) summary.textContent = `${contract.code}: ${FAIR_FIT_LOOKBACK_DAYS}-day fit unavailable`;
      return;
    }

    const allDtes = points.map((point) => point.x);
    const minDte = Math.min(...allDtes);
    const maxDte = Math.max(...allDtes);
    const fairStep = Math.max(0.05, (maxDte - minDte) / 80);
    const separateFitData = fairCurveData(model, minDte, maxDte, fairStep);

    const traces = [
      plotlyLineTrace(
        chartContractLabel(contract),
        contract.color,
        points.map((point) => point.x),
        points.map((point) => point.y),
        {
          keepGaps: true,
          width: 1.8,
          legendrank: 10,
          customdata: points.map((point) => point.time),
          hovertemplate: `${chartContractLabel(contract)}<br>DTE: %{x:.3f}<br>Spread: %{y:.2f}<br>%{customdata}<extra></extra>`,
        },
      ),
      plotlyLineTrace(
        `${contract.code} ${fairFitLookbackLabel()} Fit`,
        "#facc15",
        separateFitData.map((point) => point.x),
        separateFitData.map((point) => point.y),
        {
          keepGaps: true,
          dash: "dashdot",
          width: 1.5,
          legendrank: 100,
          hovertemplate: `${contract.code} ${fairFitLookbackLabel()} Fit<br>DTE: %{x:.3f}<br>Fair: %{y:.2f}<extra></extra>`,
        },
      ),
    ];

    if (summary) {
      summary.textContent = `${contract.code}: ${model.point_count} pts, y=${model.slope_per_day.toFixed(4)}x${model.intercept >= 0 ? "+" : ""}${model.intercept.toFixed(4)}, R2 ${model.r2.toFixed(3)}`;
    }

    renderPlotlyLineChart(
      chartId,
      selector,
      traces,
      `Spread (CMX - ${spotLabel()})`,
      `arbitrage-gold-${contract.code.toLowerCase()}-separate-${fairFitLookbackLabel().toLowerCase()}-fit`,
      {
        compact: true,
        reverseX: true,
        xRangeMax: maxDte,
        xRangeMin: minDte,
        xTitle: "Days to Expiration",
        keepCompactXAxisTitle: true,
      },
    );
  });
}

function renderBarEdgeChart(id, selector, bars) {
  destroyChart(id);
  const element = document.querySelector(selector);
  if (!element) return;
  state.charts[id] = new Chart(element, {
    type: "bar",
    data: {
      labels: bars.map((bar) => bar.label),
      datasets: [
        {
          label: "Edge",
          data: bars.map((bar) => bar.value),
          backgroundColor: bars.map((bar) =>
            asNumber(bar.value) >= 0 ? "rgba(34, 197, 94, 0.72)" : "rgba(239, 68, 68, 0.72)",
          ),
          borderColor: bars.map((bar) => (asNumber(bar.value) >= 0 ? "#22c55e" : "#ef4444")),
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => bars[items[0]?.dataIndex]?.tooltipLabel || "",
            label: (item) => `Edge: ${signed(item.raw)} USD/oz`,
          },
        },
      },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: "rgba(154, 168, 187, 0.18)" } },
      },
    },
  });
}

function renderEdgeCharts(snapshot) {
  destroyChart("contractEdge");
  destroyChart("contractDynamic90Edge");
  destroyChart("calendarEdge");
  const contractSummary = document.querySelector("#contractEdgeSummary");
  const dynamic90Summary = document.querySelector("#contractDynamic90EdgeSummary");
  const calendarSummary = document.querySelector("#calendarEdgeSummary");
  const edgeSnapshot = latestCompleteEdgeSnapshot() || snapshot;
  if (!edgeSnapshot) return;
  const recentRows = rowsWithinDays(state.rows, FAIR_FIT_LOOKBACK_DAYS);
  const contractFitItems = contractFitModelsFromPoints(dteSpreadPoints(recentRows));
  const contractFitByCode = new Map(
    contractFitItems
      .filter((item) => item.model)
      .map((item) => [item.contract.code, item.model]),
  );

  const sourceText =
    edgeSnapshot.timestamp_local === snapshot?.timestamp_local
      ? "Latest complete data"
      : `Using latest complete data from ${shortTime(edgeSnapshot.timestamp_local || edgeSnapshot.timestamp_utc)}`;
  const contractEdgeMode = currentContractEdgeMode();
  const contractEdgeLabel = contractEdgeMode === "dynamic" ? "Dynamic Fair" : "Carry Fair";
  if (contractSummary) {
    contractSummary.textContent =
      contractEdgeMode === "dynamic"
        ? `${sourceText}; edge vs Dynamic Fair`
        : `${sourceText}; edge vs Carry Fair Inputs`;
  }
  if (dynamic90Summary) {
    dynamic90Summary.textContent =
      contractFitByCode.size > 0
        ? `${sourceText}; Separate ${fairFitLookbackLabel()} fit per contract`
        : `Separate ${fairFitLookbackLabel()} fit unavailable`;
  }
  if (calendarSummary) calendarSummary.textContent = `${sourceText}; edge vs Theory Fair from Carry Inputs`;

  const activeCodes = new Set(selectedContracts().map((contract) => contract.code));
  const edgeContracts = sortContractsFarToNear(
    edgeSnapshot.contracts.filter((contract) => activeCodes.has(contract.code)),
  );
  const contractBars = edgeContracts.map((contract) => {
    const fair =
      contractEdgeMode === "dynamic"
        ? fairSpreadForModel(dynamicFairModel(), asNumber(contract.dte))
        : contractCarryFairForSnapshot(edgeSnapshot, contract);
    const spread = asNumber(contract.spread);
    return {
      label: [contract.code, `vs ${spotLabel()}`],
      tooltipLabel: `${contract.code} vs ${spotLabel()}: Actual ${money(spread)} - ${contractEdgeLabel} ${money(fair)}`,
      value: spread === null || fair === null ? null : spread - fair,
    };
  });
  const dynamic90Bars = edgeContracts.map((contract) => {
    const model = contractFitByCode.get(contract.code);
    const fair = model ? fairSpreadForModel(model, contract.dte) : null;
    const value = fair === null || contract.spread === null ? null : contract.spread - fair;
    return {
      label: [contract.code, `vs ${spotLabel()}`],
      tooltipLabel: `${contract.code} vs ${spotLabel()}: Actual ${money(contract.spread)} - ${contract.code} Separate ${fairFitLookbackLabel()} ${money(fair)}`,
      value,
    };
  });
  const pairBars = edgeSnapshot.pairs.map((pair) => ({
    label: pair.label,
    tooltipLabel: `${pair.label}: Actual ${money(pair.actual_spread)} - Theory Fair ${money(calendarCarryFairForSnapshot(edgeSnapshot, pair))}`,
    value: calendarCarryEdgeForPair(edgeSnapshot, pair),
  }));
  renderBarEdgeChart("contractEdge", "#contractEdgeChart", contractBars);
  renderBarEdgeChart("contractDynamic90Edge", "#contractDynamic90EdgeChart", dynamic90Bars);
  renderBarEdgeChart("calendarEdge", "#calendarEdgeChart", pairBars);
  syncContractEdgeModeTabs();
}

function renderSwingChart() {
  const summary = document.querySelector("#swingSummary");
  const rows = state.rows.filter((row) =>
    state.config.contracts.every((contract) => asNumber(row[`${contract.code}_spread`]) !== null),
  );

  if (rows.length < 2) {
    destroyChart("swing");
    if (summary) summary.textContent = "Need more data";
    return;
  }

  const x = rows.map(chartTimeValue);
  const hoverTimes = rows.map(chartTimeHover);
  const swingStats = [];
  const traces = selectedContracts().map((contract) => {
    const baseline = asNumber(rows[0][`${contract.code}_spread`]);
    const values = rows.map((row) => asNumber(row[`${contract.code}_spread`]) - baseline);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min;
    swingStats.push({ code: contract.code, range, min, max });
    return plotlyLineTrace(contract.code, contract.color, x, values, {
      width: 1.7,
      customdata: hoverTimes,
      hovertemplate: `${contract.code}<br>Date: %{customdata}<br>Change: %{y:.2f} USD/oz<extra></extra>`,
    });
  });

  const mostSwing = swingStats.reduce((best, item) => (item.range > best.range ? item : best), swingStats[0]);
  if (summary) {
    summary.textContent = `Most swing: ${mostSwing.code} ${money(mostSwing.range)} USD/oz`;
  }

  traces.push(
    plotlyLineTrace("Start = 0", "#eab308", x, rows.map(() => 0), {
      dash: true,
      width: 1.2,
      customdata: hoverTimes,
      hovertemplate: "Start line<br>Date: %{customdata}<br>Value: 0.00<extra></extra>",
    }),
  );

  renderPlotlyLineChart(
    "swing",
    "#swingChart",
    traces,
    "Change from start (USD/oz)",
    "arbitrage-gold-swing",
    { compact: true },
  );
}

function dynamicFairModel() {
  return state.dteAnalysis?.regression || state.config.fair_value_market_fit || state.config.fair_value;
}

function contractFairForMode(row, contract, mode) {
  const code = contract.code;
  const dte = asNumber(row[`${code}_dte`]);
  if (mode === "old") {
    return asNumber(row[`${code}_fair_spread`]) ?? fairSpreadForModel(state.config.fair_value, dte);
  }
  if (mode === "dynamic") {
    return fairSpreadForModel(dynamicFairModel(), dte);
  }
  return fairSpreadForModel(state.config.fair_value_cost_of_carry, dte, {
    spotPrice: asNumber(row.spot_price),
  });
}

function calendarCarryFairForSnapshot(snapshot, pair) {
  const spotPrice = asNumber(snapshot?.spot?.price);
  const near = snapshot?.contracts?.find((contract) => contract.code === pair.near);
  const far = snapshot?.contracts?.find((contract) => contract.code === pair.far);
  const nearFair = contractCarryFairForValues(asNumber(near?.dte), spotPrice);
  const farFair = contractCarryFairForValues(asNumber(far?.dte), spotPrice);
  if (nearFair === null || farFair === null) return null;
  return farFair - nearFair;
}

function calendarCarryEdgeForPair(snapshot, pair) {
  const actual = asNumber(pair.actual_spread);
  const fair = calendarCarryFairForSnapshot(snapshot, pair);
  return actual === null || fair === null ? null : actual - fair;
}

function sortedInsert(sorted, value) {
  let left = 0;
  let right = sorted.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (sorted[middle] < value) left = middle + 1;
    else right = middle;
  }
  sorted.splice(left, 0, value);
}

function sortedRemove(sorted, value) {
  let left = 0;
  let right = sorted.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (sorted[middle] < value) left = middle + 1;
    else right = middle;
  }
  for (let index = left; index < sorted.length; index += 1) {
    if (Object.is(sorted[index], value) || sorted[index] === value) {
      sorted.splice(index, 1);
      return;
    }
    if (sorted[index] > value) return;
  }
}

function sortedMedian(sorted) {
  if (sorted.length === 0) return null;
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function rollingMedian(values, windowSize = 864, minSamples = 120) {
  const queue = [];
  const sorted = [];
  return values.map((raw) => {
    const currentMedian = sorted.length >= minSamples ? sortedMedian(sorted) : null;
    const value = asNumber(raw);
    if (value !== null) {
      queue.push(value);
      sortedInsert(sorted, value);
      if (queue.length > windowSize) {
        sortedRemove(sorted, queue.shift());
      }
    }
    return currentMedian;
  });
}

function rollingStdDev(values, windowSize = 864, minSamples = 120) {
  const queue = [];
  let sum = 0;
  let sumSq = 0;
  return values.map((raw) => {
    const count = queue.length;
    const currentStdDev =
      count >= minSamples
        ? Math.sqrt(Math.max(0, (sumSq - (sum * sum) / count) / Math.max(1, count - 1)))
        : null;
    const value = asNumber(raw);
    if (value !== null) {
      queue.push(value);
      sum += value;
      sumSq += value * value;
      if (queue.length > windowSize) {
        const removed = queue.shift();
        sum -= removed;
        sumSq -= removed * removed;
      }
    }
    return currentStdDev;
  });
}

function latestNumericPoint(points, field = "value") {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    const value = asNumber(points[index]?.[field]);
    if (value !== null) return { ...points[index], [field]: value };
  }
  return null;
}

function spotFuturesTechBucketStart(date, timeframeValue) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();
  if (timeframeValue === "D1") {
    return Date.UTC(year, month, day);
  }
  if (timeframeValue === "H4") {
    return Date.UTC(year, month, day, Math.floor(hour / 4) * 4);
  }
  return Date.UTC(year, month, day, hour);
}

function spotFuturesSpreadPoints(rows, contract, timeframe) {
  if (!Array.isArray(rows) || !contract) return [];
  const buckets = new Map();
  rows.forEach((row) => {
    const spread = asNumber(row[`${contract.code}_spread`]);
    if (spread === null) return;
    const timeValue = row.timestamp_utc || row.timestamp_local;
    const date = new Date(timeValue || 0);
    const rowTime = date.getTime();
    if (!Number.isFinite(rowTime)) return;
    const bucketStart = spotFuturesTechBucketStart(date, timeframe.value);
    const existing = buckets.get(bucketStart);
    if (!existing || rowTime >= existing.rowTime) {
      buckets.set(bucketStart, {
        x: new Date(bucketStart).toISOString(),
        y: spread,
        rowTime,
        detail: chartTimeHover(row),
      });
    }
  });
  return [...buckets.values()].sort((left, right) => left.rowTime - right.rowTime);
}

function exponentialMovingAverage(values, period) {
  const alpha = 2 / (period + 1);
  const seedValues = [];
  let seedSum = 0;
  let ema = null;

  return values.map((raw) => {
    const value = asNumber(raw);
    if (value === null) return null;

    if (ema === null) {
      seedValues.push(value);
      seedSum += value;
      if (seedValues.length < period) return null;
      ema = seedSum / period;
      return ema;
    }

    ema = value * alpha + ema * (1 - alpha);
    return ema;
  });
}

function spotFuturesTechWindowLabel(timeframe, count) {
  if (timeframe.value === "H1") return `${count} hours`;
  if (timeframe.value === "D1") return `${count} days`;
  return `${count} ${timeframe.label} bars`;
}

function evenlySpacedIndexes(length, targetCount = 7) {
  if (length <= 0) return [];
  if (length <= targetCount) return Array.from({ length }, (_, index) => index);
  const indexes = new Set();
  const step = (length - 1) / (targetCount - 1);
  for (let index = 0; index < targetCount; index += 1) {
    indexes.add(Math.round(index * step));
  }
  return [...indexes].sort((left, right) => left - right);
}

function spotFuturesTechTickLabel(point, timeframe) {
  const date = new Date(point?.x || 0);
  if (Number.isNaN(date.getTime())) return point?.detail || "";
  const dateText = date.toLocaleDateString([], {
    month: "short",
    day: "2-digit",
  });
  if (timeframe.value === "D1") return dateText;
  const timeText = date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${dateText}<br>${timeText}`;
}

function renderSpotFuturesTechChart() {
  const summary = document.querySelector("#spotFuturesTechSummary");
  const contract = ensureSpotFuturesTechSelection();
  syncSpotFuturesTechControls();
  destroyChart("spotFuturesTech");

  if (!contract) {
    if (summary) summary.textContent = "Need futures contract";
    return;
  }

  const timeframe = spotFuturesTechTimeframe();
  const allPoints = spotFuturesSpreadPoints(state.rows, contract, timeframe);
  if (allPoints.length < 2) {
    if (summary) summary.textContent = `${contract.code} - ${spotLabel()} | Need more spread data`;
    return;
  }

  const allSpread = allPoints.map((point) => point.y);
  const allMa13 = exponentialMovingAverage(allSpread, 13);
  const allMa33 = exponentialMovingAverage(allSpread, 33);
  const displayStartIndex = Math.max(0, allPoints.length - SPOT_FUTURES_TECH_DISPLAY_BARS);
  const points = allPoints.slice(displayStartIndex);
  const x = points.map((point, index) => index);
  const spread = points.map((point) => point.y);
  const hoverTimes = points.map((point) => point.detail);
  const ma13 = allMa13.slice(displayStartIndex);
  const ma33 = allMa33.slice(displayStartIndex);
  const tickIndexes = evenlySpacedIndexes(points.length);
  const tickText = tickIndexes.map((index) => spotFuturesTechTickLabel(points[index], timeframe));
  const latestSpread = latestNumericPoint(points.map((point) => ({ ...point, value: point.y })));
  const latestMa13 = latestNumericPoint(ma13.map((value, index) => ({ value, detail: hoverTimes[index] })));
  const latestMa33 = latestNumericPoint(ma33.map((value, index) => ({ value, detail: hoverTimes[index] })));

  if (summary) {
    const spreadText = latestSpread ? `Spread ${money(latestSpread.value)}` : "Spread -";
    const ma13Text = latestMa13 ? `EMA13 ${money(latestMa13.value)}` : "EMA13 pending";
    const ma33Text = latestMa33 ? `EMA33 ${money(latestMa33.value)}` : "EMA33 pending";
    summary.textContent = `${contract.code} - ${spotLabel()} | ${timeframe.label}: ${spreadText}, ${ma13Text}, ${ma33Text} | Last ${spotFuturesTechWindowLabel(timeframe, points.length)}`;
  }

  const traces = [
    plotlyLineTrace(`${contract.code} - ${spotLabel()}`, contract.color, x, spread, {
      width: 1.8,
      keepGaps: true,
      customdata: hoverTimes,
      hovertemplate: `${contract.code} - ${spotLabel()}<br>Date: %{customdata}<br>Spread: %{y:.2f} USD/oz<extra></extra>`,
    }),
    plotlyLineTrace("EMA13", "#facc15", x, ma13, {
      width: 1.45,
      keepGaps: true,
      customdata: hoverTimes,
      hovertemplate: `EMA13<br>Date: %{customdata}<br>EMA: %{y:.2f} USD/oz<extra></extra>`,
    }),
    plotlyLineTrace("EMA33", "#f472b6", x, ma33, {
      width: 1.45,
      keepGaps: true,
      customdata: hoverTimes,
      hovertemplate: `EMA33<br>Date: %{customdata}<br>EMA: %{y:.2f} USD/oz<extra></extra>`,
    }),
  ];

  renderPlotlyLineChart(
    "spotFuturesTech",
    "#spotFuturesTechChart",
    traces,
    "Spot-Futures Spread (USD/oz)",
    `arbitrage-gold-${contract.code.toLowerCase()}-${timeframe.label.toLowerCase()}-spread-ema`,
    {
      compact: true,
      hovermode: "x unified",
      xTitle: "Bars",
      xTickvals: tickIndexes,
      xTicktext: tickText,
    },
  );
}

function renderHistoryCharts() {
  const x = state.rows.map(chartTimeValue);
  const hoverTimes = state.rows.map(chartTimeHover);
  const calendarDisplayLatestTime = Math.max(
    ...state.rows
      .map((row) => new Date(row.timestamp_utc || row.timestamp_local || 0).getTime())
      .filter(Number.isFinite),
  );
  const calendarDisplayCutoff = Number.isFinite(calendarDisplayLatestTime)
    ? calendarDisplayLatestTime - CALENDAR_SPREAD_DISPLAY_DAYS * 86400 * 1000
    : null;
  const calendarDisplayIndexes = state.rows
    .map((row, index) => ({
      index,
      time: new Date(row.timestamp_utc || row.timestamp_local || 0).getTime(),
    }))
    .filter((point) => calendarDisplayCutoff === null || (Number.isFinite(point.time) && point.time >= calendarDisplayCutoff))
    .map((point) => point.index);
  const calendarDisplayX = calendarDisplayIndexes.map((index) => x[index]);
  const calendarDisplayHoverTimes = calendarDisplayIndexes.map((index) => hoverTimes[index]);
  const historyTrace = (label, color, field, options = {}) => {
    const values = state.rows.map((row) => asNumber(row[field]));
    return plotlyLineTrace(label, color, x, values, {
      dash: options.dash,
      width: options.width || 1.7,
      customdata: hoverTimes,
      hovertemplate: `${label}<br>Date: %{customdata}<br>${options.valueLabel || "Value"}: %{y:.2f} USD/oz<extra></extra>`,
    });
  };

  const calendarOldTraces = state.pairs.flatMap((pair, index) => {
    const palette = ["#38bdf8", "#f97316", "#22c55e"];
    const color = palette[index % palette.length];
    const actual = state.rows.map((row) => asNumber(row[`${pair.code}_actual`]));
    const theoryFairSeries = state.rows.map((row) => calendarCarryFairForRow(row, pair));
    return [
      plotlyLineTrace(pair.label, color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => actual[pointIndex]), {
        width: 1.9,
        legendgroup: pair.label,
        legendrank: 10 + index,
        customdata: calendarDisplayHoverTimes,
        hovertemplate: `${pair.label}<br>Date: %{customdata}<br>Spread: %{y:.2f} USD/oz<extra></extra>`,
      }),
      plotlyLineTrace(index === 0 ? "Theory Fair" : `${pair.label} Theory`, "#eab308", calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => theoryFairSeries[pointIndex]), {
        dash: true,
        width: 1.4,
        opacity: 0.9,
        showlegend: false,
        legendgroup: pair.label,
        customdata: calendarDisplayHoverTimes,
        hovertemplate: `${pair.label} Theory Fair<br>Date: %{customdata}<br>Theory Fair: %{y:.2f} USD/oz<extra></extra>`,
      }),
    ];
  });
  renderPlotlyLineChart(
    "calendarOld",
    "#calendarOldChart",
    calendarOldTraces,
    "Calendar Spread Theory Fair (USD/oz)",
    "arbitrage-gold-calendar-spread-theory-fair",
  );
  const calendarOldSummary = document.querySelector("#calendarOldSummary");
  if (calendarOldSummary) {
    calendarOldSummary.textContent = `Straight theory fair from Carry Fair Inputs | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
  }

  const calendarRvWindowRows = 864;
  const calendarRvMinRows = 120;
  const calendarRvData = state.pairs.map((pair, index) => {
    const palette = ["#38bdf8", "#f97316", "#22c55e"];
    const color = palette[index % palette.length];
    const actual = state.rows.map((row) => asNumber(row[`${pair.code}_actual`]));
    const center = state.rows.map((row) => calendarCarryFairForRow(row, pair));
    const deviation = actual.map((value, pointIndex) => {
      const centerValue = asNumber(center[pointIndex]);
      if (value === null || centerValue === null) return null;
      return value - centerValue;
    });
    return { pair, color, actual, center, deviation };
  });

  const calendarSdSummary = document.querySelector("#calendarSdSummary");
  const calendarSdStats = [];
  const calendarSdTraces = calendarRvData.flatMap((item, index) => {
    const sdValues = rollingStdDev(item.deviation, calendarRvWindowRows, calendarRvMinRows);
    const points = item.actual.map((actual, pointIndex) => {
      const center = item.center[pointIndex];
      const deviation = item.deviation[pointIndex];
      const sd = sdValues[pointIndex];
      const twoSd = sd === null ? null : sd * 2;
      const threeSd = sd === null ? null : sd * 3;
      let status = "SD pending";
      if (sd !== null && sd > 0 && deviation !== null) {
        const absDeviation = Math.abs(deviation);
        if (absDeviation >= threeSd) {
          status = deviation > 0 ? "above +3SD" : "below -3SD";
        } else if (absDeviation >= twoSd) {
          status = deviation > 0 ? "above +2SD" : "below -2SD";
        } else {
          status = "inside +/-2SD";
        }
      }
      return {
        pair: item.pair.label,
        actual,
        center,
        deviation,
        sd,
        twoSd,
        threeSd,
        sdDistance: sd !== null && sd > 0 && deviation !== null ? deviation / sd : null,
        status,
        time: hoverTimes[pointIndex],
      };
    });
    const latest = latestNumericPoint(points, "sdDistance");
    if (latest) calendarSdStats.push(latest);
    const band = (multiplier, direction) =>
      points.map((point) =>
        asNumber(point.center) === null || asNumber(point.sd) === null
          ? null
          : point.center + direction * multiplier * point.sd,
      );
    const upper2 = band(2, 1);
    const lower2 = band(2, -1);
    const upper3 = band(3, 1);
    const lower3 = band(3, -1);
    const pointDetails = points.map(
      (point) =>
        `${point.time}<br>Theory Fair ${money(point.center)} / Dev ${signed(point.deviation)} USD/oz<br>SD ${money(point.sd)} / 2SD ${money(point.twoSd)} / 3SD ${money(point.threeSd)}<br>${point.status}`,
    );

    return [
      plotlyLineTrace(item.pair.label, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.actual[pointIndex]), {
        width: 1.9,
        legendgroup: item.pair.label,
        legendrank: 10 + index,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label}<br>Spread: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(index === 0 ? "Theory Fair" : `${item.pair.label} Theory Fair`, "#facc15", calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.center[pointIndex]), {
        dash: true,
        width: 1.35,
        opacity: 0.88,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} Theory Fair<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} +2SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => upper2[pointIndex]), {
        dash: "dashdot",
        width: 1,
        opacity: 0.48,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} +2SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} -2SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => lower2[pointIndex]), {
        dash: "dashdot",
        width: 1,
        opacity: 0.48,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} -2SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} +3SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => upper3[pointIndex]), {
        dash: "dot",
        width: 0.9,
        opacity: 0.34,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} +3SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} -3SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => lower3[pointIndex]), {
        dash: "dot",
        width: 0.9,
        opacity: 0.34,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} -3SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
    ];
  });

  const strongestSdSignal = calendarSdStats.reduce(
    (best, item) => (!best || Math.abs(item.sdDistance) > Math.abs(best.sdDistance) ? item : best),
    null,
  );
  if (calendarSdSummary) {
    if (strongestSdSignal) {
      calendarSdSummary.textContent = `${strongestSdSignal.pair}: Spread ${money(strongestSdSignal.actual)} vs Fair ${money(strongestSdSignal.center)} (${signed(strongestSdSignal.deviation)}), ${strongestSdSignal.status}; 2SD ${money(strongestSdSignal.twoSd)} / 3SD ${money(strongestSdSignal.threeSd)} | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
    } else {
      calendarSdSummary.textContent = `Theory fair with +/-2SD and +/-3SD bands | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
    }
  }

  renderPlotlyLineChart(
    "calendarSd",
    "#calendarSdChart",
    calendarSdTraces,
    "Calendar Spread SD Bands (USD/oz)",
    "arbitrage-gold-calendar-spread-sd-bands",
  );

  const calendarZScoreSummary = document.querySelector("#calendarZScoreSummary");
  const calendarZScoreStats = [];
  const calendarZScoreTraces = calendarRvData.map((item, index) => {
    const sdValues = rollingStdDev(item.deviation, calendarRvWindowRows, calendarRvMinRows);
    const points = item.actual.map((actual, pointIndex) => {
      const center = item.center[pointIndex];
      const deviation = item.deviation[pointIndex];
      const sd = sdValues[pointIndex];
      const zScore = sd !== null && sd > 0 && deviation !== null ? deviation / sd : null;
      let status = "Z pending";
      if (zScore !== null) {
        const absZ = Math.abs(zScore);
        if (absZ >= 3) {
          status = zScore > 0 ? "above +3SD" : "below -3SD";
        } else if (absZ >= 2) {
          status = zScore > 0 ? "above +2SD" : "below -2SD";
        } else {
          status = "inside +/-2SD";
        }
      }
      return {
        pair: item.pair.label,
        actual,
        center,
        deviation,
        sd,
        zScore,
        status,
        time: hoverTimes[pointIndex],
      };
    });
    const latest = latestNumericPoint(points, "zScore");
    if (latest) calendarZScoreStats.push(latest);
    const pointDetails = points.map(
      (point) =>
        `${point.time}<br>Spread ${money(point.actual)} / Theory Fair ${money(point.center)}<br>Dev ${signed(point.deviation)} USD/oz / SD ${money(point.sd)}<br>${point.status}`,
    );
    return plotlyLineTrace(item.pair.label, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => points[pointIndex].zScore), {
      width: 1.9,
      legendgroup: item.pair.label,
      legendrank: 10 + index,
      customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
      hovertemplate: `${item.pair.label}<br>Z-score: %{y:.2f}<br>%{customdata}<extra></extra>`,
    });
  });
  const zReferenceLine = (label, value, color, dash, width, opacity, showlegend, legendgroup, legendrank) =>
    plotlyLineTrace(label, color, calendarDisplayX, calendarDisplayX.map(() => value), {
      dash,
      width,
      opacity,
      showlegend,
      legendgroup,
      legendrank,
      customdata: calendarDisplayHoverTimes,
      hovertemplate: `${label}<br>Date: %{customdata}<br>Z-score: %{y:.2f}<extra></extra>`,
    });
  calendarZScoreTraces.push(
    zReferenceLine("Z = 0", 0, "#eab308", true, 1.3, 0.92, true, "calendarZZero", 80),
    zReferenceLine("+/-2 / +/-3 SD", 2, "#fb923c", "dashdot", 1.05, 0.7, true, "calendarZThresholds", 90),
    zReferenceLine("-2 SD", -2, "#fb923c", "dashdot", 1.05, 0.7, false, "calendarZThresholds", 91),
    zReferenceLine("+3 SD", 3, "#f87171", "dot", 1, 0.64, false, "calendarZThresholds", 92),
    zReferenceLine("-3 SD", -3, "#f87171", "dot", 1, 0.64, false, "calendarZThresholds", 93),
  );
  const strongestZScoreSignal = calendarZScoreStats.reduce(
    (best, item) => (!best || Math.abs(item.zScore) > Math.abs(best.zScore) ? item : best),
    null,
  );
  if (calendarZScoreSummary) {
    if (strongestZScoreSignal) {
      calendarZScoreSummary.textContent = `${strongestZScoreSignal.pair}: Z ${signed(strongestZScoreSignal.zScore)}, ${strongestZScoreSignal.status}; Dev ${signed(strongestZScoreSignal.deviation)} USD/oz | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
    } else {
      calendarZScoreSummary.textContent = `Calendar spread deviation from theory fair / rolling SD | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
    }
  }

  renderPlotlyLineChart(
    "calendarZScore",
    "#calendarZScoreChart",
    calendarZScoreTraces,
    "Calendar Spread Z-score",
    "arbitrage-gold-calendar-spread-z-score",
  );

  const calendarDynamicData = state.pairs.map((pair, index) => {
    const palette = ["#38bdf8", "#f97316", "#22c55e"];
    const color = palette[index % palette.length];
    const actual = state.rows.map((row) => asNumber(row[`${pair.code}_actual`]));
    const center = rollingMedian(actual, calendarRvWindowRows, calendarRvMinRows);
    const deviation = actual.map((value, pointIndex) => {
      const centerValue = asNumber(center[pointIndex]);
      if (value === null || centerValue === null) return null;
      return value - centerValue;
    });
    return { pair, color, actual, center, deviation };
  });

  const calendarDynamicEdgeSummary = document.querySelector("#calendarDynamicEdgeSummary");
  const calendarDynamicEdgeStats = [];
  const calendarDynamicEdgeBars = calendarDynamicData.map((item) => {
    const points = item.actual.map((actual, pointIndex) => {
      const center = item.center[pointIndex];
      const deviation =
        actual === null || asNumber(center) === null ? null : actual - center;
      return {
        pair: item.pair.label,
        actual,
        center,
        deviation,
        time: hoverTimes[pointIndex],
      };
    });
    const latest = latestNumericPoint(points, "deviation");
    if (latest) calendarDynamicEdgeStats.push(latest);
    return {
      label: item.pair.label,
      tooltipLabel: latest
        ? `${item.pair.label}: Actual ${money(latest.actual)} - Dynamic Fair ${money(latest.center)}`
        : item.pair.label,
      value: latest?.deviation ?? null,
    };
  });
  renderBarEdgeChart("calendarDynamicEdge", "#calendarDynamicEdgeChart", calendarDynamicEdgeBars);
  const strongestDynamicEdge = calendarDynamicEdgeStats.reduce(
    (best, item) => (!best || Math.abs(item.deviation) > Math.abs(best.deviation) ? item : best),
    null,
  );
  if (calendarDynamicEdgeSummary) {
    calendarDynamicEdgeSummary.textContent = strongestDynamicEdge
      ? `${strongestDynamicEdge.pair}: Spread ${money(strongestDynamicEdge.actual)} vs Dyn Fair ${money(strongestDynamicEdge.center)} (${signed(strongestDynamicEdge.deviation)}) | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`
      : `Far month - near month vs dynamic fair | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
  }

  const calendarDynamicFairTraces = calendarDynamicData.flatMap((item, index) => [
    plotlyLineTrace(item.pair.label, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.actual[pointIndex]), {
      width: 1.9,
      legendgroup: item.pair.label,
      legendrank: 10 + index,
      customdata: calendarDisplayHoverTimes,
      hovertemplate: `${item.pair.label}<br>Date: %{customdata}<br>Spread: %{y:.2f} USD/oz<extra></extra>`,
    }),
    plotlyLineTrace(index === 0 ? "Dynamic Fair" : `${item.pair.label} Dynamic`, "#eab308", calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.center[pointIndex]), {
      dash: true,
      width: 1.4,
      opacity: 0.9,
      showlegend: false,
      legendgroup: item.pair.label,
      customdata: calendarDisplayHoverTimes,
      hovertemplate: `${item.pair.label} Dynamic Fair<br>Date: %{customdata}<br>Dynamic Fair: %{y:.2f} USD/oz<extra></extra>`,
    }),
  ]);
  renderPlotlyLineChart(
    "calendarDynamicFair",
    "#calendarDynamicFairChart",
    calendarDynamicFairTraces,
    "Calendar Spread Dynamic Fair (USD/oz)",
    "arbitrage-gold-calendar-spread-dynamic-fair",
  );
  const calendarDynamicFairSummary = document.querySelector("#calendarDynamicFairSummary");
  if (calendarDynamicFairSummary) {
    calendarDynamicFairSummary.textContent = `Rolling median dynamic fair | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
  }

  const calendarDynamicSdSummary = document.querySelector("#calendarDynamicSdSummary");
  const calendarDynamicSdStats = [];
  const calendarDynamicSdTraces = calendarDynamicData.flatMap((item, index) => {
    const sdValues = rollingStdDev(item.deviation, calendarRvWindowRows, calendarRvMinRows);
    const points = item.actual.map((actual, pointIndex) => {
      const center = item.center[pointIndex];
      const deviation = item.deviation[pointIndex];
      const sd = sdValues[pointIndex];
      const twoSd = sd === null ? null : sd * 2;
      const threeSd = sd === null ? null : sd * 3;
      let status = "SD pending";
      if (sd !== null && sd > 0 && deviation !== null) {
        const absDeviation = Math.abs(deviation);
        if (absDeviation >= threeSd) {
          status = deviation > 0 ? "above +3SD" : "below -3SD";
        } else if (absDeviation >= twoSd) {
          status = deviation > 0 ? "above +2SD" : "below -2SD";
        } else {
          status = "inside +/-2SD";
        }
      }
      return {
        pair: item.pair.label,
        actual,
        center,
        deviation,
        sd,
        twoSd,
        threeSd,
        sdDistance: sd !== null && sd > 0 && deviation !== null ? deviation / sd : null,
        status,
        time: hoverTimes[pointIndex],
      };
    });
    const latest = latestNumericPoint(points, "sdDistance");
    if (latest) calendarDynamicSdStats.push(latest);
    const band = (multiplier, direction) =>
      points.map((point) =>
        asNumber(point.center) === null || asNumber(point.sd) === null
          ? null
          : point.center + direction * multiplier * point.sd,
      );
    const upper2 = band(2, 1);
    const lower2 = band(2, -1);
    const upper3 = band(3, 1);
    const lower3 = band(3, -1);
    const pointDetails = points.map(
      (point) =>
        `${point.time}<br>Dynamic Fair ${money(point.center)} / Dev ${signed(point.deviation)} USD/oz<br>SD ${money(point.sd)} / 2SD ${money(point.twoSd)} / 3SD ${money(point.threeSd)}<br>${point.status}`,
    );

    return [
      plotlyLineTrace(item.pair.label, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.actual[pointIndex]), {
        width: 1.9,
        legendgroup: item.pair.label,
        legendrank: 10 + index,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label}<br>Spread: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(index === 0 ? "Dynamic Fair" : `${item.pair.label} Dynamic Fair`, "#facc15", calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => item.center[pointIndex]), {
        dash: true,
        width: 1.35,
        opacity: 0.88,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} Dynamic Fair<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} +2SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => upper2[pointIndex]), {
        dash: "dashdot",
        width: 1,
        opacity: 0.48,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} +2SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} -2SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => lower2[pointIndex]), {
        dash: "dashdot",
        width: 1,
        opacity: 0.48,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} -2SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} +3SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => upper3[pointIndex]), {
        dash: "dot",
        width: 0.9,
        opacity: 0.34,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} +3SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
      plotlyLineTrace(`${item.pair.label} -3SD`, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => lower3[pointIndex]), {
        dash: "dot",
        width: 0.9,
        opacity: 0.34,
        showlegend: false,
        legendgroup: item.pair.label,
        customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
        hovertemplate: `${item.pair.label} -3SD band<br>Band: %{y:.2f} USD/oz<br>%{customdata}<extra></extra>`,
      }),
    ];
  });
  const strongestDynamicSdSignal = calendarDynamicSdStats.reduce(
    (best, item) => (!best || Math.abs(item.sdDistance) > Math.abs(best.sdDistance) ? item : best),
    null,
  );
  if (calendarDynamicSdSummary) {
    calendarDynamicSdSummary.textContent = strongestDynamicSdSignal
      ? `${strongestDynamicSdSignal.pair}: Spread ${money(strongestDynamicSdSignal.actual)} vs Dyn Fair ${money(strongestDynamicSdSignal.center)} (${signed(strongestDynamicSdSignal.deviation)}), ${strongestDynamicSdSignal.status}; 2SD ${money(strongestDynamicSdSignal.twoSd)} / 3SD ${money(strongestDynamicSdSignal.threeSd)} | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`
      : `Dynamic fair with +/-2SD and +/-3SD bands | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
  }
  renderPlotlyLineChart(
    "calendarDynamicSd",
    "#calendarDynamicSdChart",
    calendarDynamicSdTraces,
    "Calendar Spread Dynamic SD Bands (USD/oz)",
    "arbitrage-gold-calendar-spread-dynamic-sd-bands",
  );

  const calendarDynamicZScoreSummary = document.querySelector("#calendarDynamicZScoreSummary");
  const calendarDynamicZScoreStats = [];
  const calendarDynamicZScoreTraces = calendarDynamicData.map((item, index) => {
    const sdValues = rollingStdDev(item.deviation, calendarRvWindowRows, calendarRvMinRows);
    const points = item.actual.map((actual, pointIndex) => {
      const center = item.center[pointIndex];
      const deviation = item.deviation[pointIndex];
      const sd = sdValues[pointIndex];
      const zScore = sd !== null && sd > 0 && deviation !== null ? deviation / sd : null;
      let status = "Z pending";
      if (zScore !== null) {
        const absZ = Math.abs(zScore);
        if (absZ >= 3) {
          status = zScore > 0 ? "above +3SD" : "below -3SD";
        } else if (absZ >= 2) {
          status = zScore > 0 ? "above +2SD" : "below -2SD";
        } else {
          status = "inside +/-2SD";
        }
      }
      return {
        pair: item.pair.label,
        actual,
        center,
        deviation,
        sd,
        zScore,
        status,
        time: hoverTimes[pointIndex],
      };
    });
    const latest = latestNumericPoint(points, "zScore");
    if (latest) calendarDynamicZScoreStats.push(latest);
    const pointDetails = points.map(
      (point) =>
        `${point.time}<br>Spread ${money(point.actual)} / Dynamic Fair ${money(point.center)}<br>Dev ${signed(point.deviation)} USD/oz / SD ${money(point.sd)}<br>${point.status}`,
    );
    return plotlyLineTrace(item.pair.label, item.color, calendarDisplayX, calendarDisplayIndexes.map((pointIndex) => points[pointIndex].zScore), {
      width: 1.9,
      legendgroup: item.pair.label,
      legendrank: 10 + index,
      customdata: calendarDisplayIndexes.map((pointIndex) => pointDetails[pointIndex]),
      hovertemplate: `${item.pair.label}<br>Z-score: %{y:.2f}<br>%{customdata}<extra></extra>`,
    });
  });
  calendarDynamicZScoreTraces.push(
    zReferenceLine("Z = 0", 0, "#eab308", true, 1.3, 0.92, true, "calendarDynamicZZero", 80),
    zReferenceLine("+/-2 / +/-3 SD", 2, "#fb923c", "dashdot", 1.05, 0.7, true, "calendarDynamicZThresholds", 90),
    zReferenceLine("-2 SD", -2, "#fb923c", "dashdot", 1.05, 0.7, false, "calendarDynamicZThresholds", 91),
    zReferenceLine("+3 SD", 3, "#f87171", "dot", 1, 0.64, false, "calendarDynamicZThresholds", 92),
    zReferenceLine("-3 SD", -3, "#f87171", "dot", 1, 0.64, false, "calendarDynamicZThresholds", 93),
  );
  const strongestDynamicZScoreSignal = calendarDynamicZScoreStats.reduce(
    (best, item) => (!best || Math.abs(item.zScore) > Math.abs(best.zScore) ? item : best),
    null,
  );
  if (calendarDynamicZScoreSummary) {
    calendarDynamicZScoreSummary.textContent = strongestDynamicZScoreSignal
      ? `${strongestDynamicZScoreSignal.pair}: Z ${signed(strongestDynamicZScoreSignal.zScore)}, ${strongestDynamicZScoreSignal.status}; Dev ${signed(strongestDynamicZScoreSignal.deviation)} USD/oz | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`
      : `Calendar spread deviation from dynamic fair / rolling SD | Last ${CALENDAR_SPREAD_DISPLAY_DAYS}D`;
  }
  renderPlotlyLineChart(
    "calendarDynamicZScore",
    "#calendarDynamicZScoreChart",
    calendarDynamicZScoreTraces,
    "Calendar Spread Dynamic Z-score",
    "arbitrage-gold-calendar-spread-dynamic-z-score",
  );
}

function selectedTableColumns() {
  const columns = ["timestamp_local", "status", "note", "spot_price"];
  state.config.contracts.forEach((contract) => {
    columns.push(
      `${contract.code}_price`,
      `${contract.code}_spread`,
      `${contract.code}_fair_spread`,
      `${contract.code}_edge`,
    );
  });
  state.pairs.forEach((pair) => {
    columns.push(`${pair.code}_actual`, `${pair.code}_fair`, `${pair.code}_edge`);
  });
  return columns;
}

function renderTable() {
  const columns = selectedTableColumns();
  const head = document.querySelector("#historyHead");
  const body = document.querySelector("#historyBody");
  head.innerHTML = columns.map((column) => `<th>${column}</th>`).join("");
  const rows = [...(state.allRows.length ? state.allRows : state.rows)].slice(-100).reverse();
  body.innerHTML = rows
    .map(
      (row) => `
      <tr>
        ${columns
          .map((column) => {
            const contract = state.config.contracts.find(
              (item) => column === `${item.code}_fair_spread` || column === `${item.code}_edge`,
            );
            const pair = state.pairs.find((item) => column === `${item.code}_fair` || column === `${item.code}_edge`);
            let raw = row[column];
            if (contract && column === `${contract.code}_fair_spread`) {
              raw = contractCarryFairForRow(row, contract);
            } else if (contract && column === `${contract.code}_edge`) {
              raw = contractCarryEdgeForRow(row, contract);
            } else if (pair && column === `${pair.code}_fair`) {
              raw = calendarCarryFairForRow(row, pair);
            } else if (pair && column === `${pair.code}_edge`) {
              raw = calendarCarryEdgeForRow(row, pair);
            }
            const numeric = asNumber(raw);
            const value =
              column.includes("timestamp") || numeric === null ? raw || "-" : money(numeric);
            const className = column.endsWith("_edge") ? edgeClass(numeric) : "";
            return `<td class="${className}">${value}</td>`;
          })
          .join("")}
      </tr>`,
    )
    .join("");
  const totalRows = state.allRows.length || state.rows.length;
  document.querySelector("#rowCount").textContent =
    totalRows === state.rows.length
      ? `${compactFormat.format(state.rows.length)} rows`
      : `${compactFormat.format(state.rows.length)} plotted / ${compactFormat.format(totalRows)} rows`;
}

function renderAll() {
  const latestRow = state.rows[state.rows.length - 1];
  const snapshot = snapshotWithCarryCalculations(state.latest || snapshotFromRow(latestRow));
  renderMarketStrip(snapshot);
  renderBasisReturnForecast(snapshot);
  renderBasisNetReturnForecast(snapshot);
  renderCarryInputs(snapshot);
  renderDteChart(snapshot);
  renderSpotFuturesTechChart();
  renderSeparateContract30Charts();
  renderEdgeCharts(snapshot);
  renderHistoryCharts();
  renderTable();
  syncCalendarSectionsVisibility();
  if (window.lucide) window.lucide.createIcons();
}

async function loadConfig() {
  const payload = await getJson("/api/config");
  state.config = payload.config;
  state.pairs = payload.pairs;
  initializeSelectedContracts();
}

async function loadCarryInputs() {
  const fallback = {
    status: "partial",
    method: "cost_of_carry",
    model: state.config?.fair_value_cost_of_carry || {},
    components: [
      {
        key: "risk_free_rate",
        label: "Risk-free rate",
        rate: state.config?.fair_value_cost_of_carry?.risk_free_rate,
        source: "Config fallback",
        status: "fallback",
        note: "Carry input endpoint unavailable",
      },
      {
        key: "storage_rate",
        label: "Storage",
        rate: state.config?.fair_value_cost_of_carry?.storage_rate,
        source: "Config assumption",
        status: "manual",
      },
      {
        key: "insurance_rate",
        label: "Insurance",
        rate: state.config?.fair_value_cost_of_carry?.insurance_rate,
        source: "Config assumption",
        status: "manual",
      },
      {
        key: "lease_rate",
        label: "Lease rate",
        rate: state.config?.fair_value_cost_of_carry?.lease_rate,
        source: "Config assumption",
        status: "manual",
      },
      {
        key: "convenience_yield",
        label: "Convenience yield",
        rate: state.config?.fair_value_cost_of_carry?.convenience_yield,
        source: "Config assumption",
        status: "manual",
      },
    ],
    errors: ["Carry input endpoint unavailable"],
  };
  try {
    state.carryInputs = await getJson("/api/carry-inputs");
  } catch (error) {
    state.carryInputs = fallback;
    state.carryInputs.errors = [error.message];
    console.warn("Carry inputs unavailable:", error.message);
  }
  if (state.carryInputs?.model && state.config?.fair_value_cost_of_carry) {
    state.config.fair_value_cost_of_carry = {
      ...state.config.fair_value_cost_of_carry,
      ...state.carryInputs.model,
    };
  }
}

async function loadHistory() {
  const limit = state.config?.data_source?.history_limit || 5000;
  const payload = await getJson(`/api/history?limit=${limit}&compact=1`);
  state.allRows = (payload.rows || []).sort((a, b) => {
    const left = new Date(a.timestamp_utc || a.timestamp_local || 0).getTime();
    const right = new Date(b.timestamp_utc || b.timestamp_local || 0).getTime();
    return left - right;
  });
  const okRows = state.allRows.filter(isPlottableRow);
  const syncedRows = state.allRows.filter(isSyncedHistoryRow);
  state.rows = syncedRows.length ? syncedRows : okRows;
}

async function loadDteAnalysis() {
  if (state.config?.data_source?.provider !== "mt5") {
    state.dteAnalysis = null;
    return;
  }
  try {
    state.dteAnalysis = await getJson("/api/mt5/dte-analysis");
  } catch (error) {
    state.dteAnalysis = null;
    console.warn("MT5 DTE analysis unavailable:", error.message);
  }
}

async function loadTradingCosts() {
  const fallback = {
    status: "partial",
    source: "config_fallback",
    config: { ...DEFAULT_TRADING_COSTS, ...(state.config?.trading_costs || {}) },
    errors: ["MT5 trading cost endpoint unavailable"],
    commission_fields_available: false,
  };
  if (state.config?.data_source?.provider !== "mt5") {
    state.tradingCosts = fallback;
    syncBasisNetCostControls();
    return;
  }
  try {
    state.tradingCosts = await getJson("/api/mt5/trading-costs");
  } catch (error) {
    state.tradingCosts = fallback;
    state.tradingCosts.errors = [error.message];
    console.warn("MT5 trading costs unavailable:", error.message);
  }
  syncBasisNetCostControls();
}

async function refreshAndSave(payload = {}) {
  const button = document.querySelector("#refreshButton");
  button.disabled = true;
  setStatus("", "Fetching");
  try {
    state.latest = await postJson("/api/refresh", payload);
    await Promise.all([loadHistory(), loadDteAnalysis()]);
    renderAll();
    if (state.latest.errors?.length) {
      setStatus(state.latest.status, `${state.latest.status}: ${state.latest.errors[0]}`);
    } else {
      const status = state.latest.status || "ok";
      const saveResult = state.latest.save_result || {};
      const label =
        saveResult.reason === "not_saved_no_new_mt5_tick"
          ? "No new MT5 tick"
          : saveResult.reason?.startsWith("not_saved_status_")
            ? `${status}: not saved`
            : status === "ok"
          ? "Live polling"
          : status === "stale"
            ? "Source stale"
            : status === "partial"
              ? "Partial data"
              : "Data error";
      setStatus(status, label);
    }
  } catch (error) {
    setStatus("error", error.message);
  } finally {
    button.disabled = false;
  }
}

async function backfillHistory() {
  const button = document.querySelector("#backfillButton");
  const timeframe = historyTimeframeName();
  button.disabled = true;
  setStatus("", `Syncing MT5 ${timeframe}`);
  try {
    const payload = await postJson("/api/backfill", {
      range: "50000",
      interval: timeframe.toLowerCase(),
      traded_only: false,
      replace_backfill: true,
    });
    await Promise.all([loadHistory(), loadDteAnalysis()]);
    state.latest = null;
    renderAll();
    setStatus("ok", `Synced ${payload.added} MT5 ${timeframe} rows`);
    return payload;
  } catch (error) {
    setStatus("error", error.message);
    throw error;
  } finally {
    button.disabled = false;
  }
}

function setupActions() {
  setupWorkspaceTabs();
  setupBasisNetCostControls();
  setupCarryInputControls();
  setupSpotFuturesTechControls();
  syncCalendarSectionsVisibility();
  syncContractEdgeModeTabs();
  const carryToggle = document.querySelector("#carryInputToggleButton");
  if (carryToggle) {
    carryToggle.addEventListener("click", () => {
      state.carryInputsOpen = !state.carryInputsOpen;
      saveCarryInputsState();
      syncCarryInputsVisibility();
      if (window.lucide) window.lucide.createIcons();
    });
  }
  [
    { button: "#calendarTheoryToggleButton", section: "theory", stateKey: "calendarTheoryOpen" },
    { button: "#calendarDynamicToggleButton", section: "dynamic", stateKey: "calendarDynamicOpen" },
  ].forEach(({ button, section, stateKey }) => {
    const toggle = document.querySelector(button);
    if (!toggle) return;
    toggle.addEventListener("click", () => {
      state[stateKey] = !state[stateKey];
      saveCalendarSectionState(section);
      syncCalendarSectionVisibility(section);
      if (window.lucide) window.lucide.createIcons();
    });
  });
  document.querySelectorAll("[data-contract-edge-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.contractEdgeMode;
      if (mode !== "dynamic" && mode !== "carry") return;
      state.contractEdgeMode = mode;
      saveContractEdgeModeState();
      syncContractEdgeModeTabs();
      renderEdgeCharts(state.latest || snapshotFromRow(state.rows[state.rows.length - 1]));
    });
  });
  document.querySelector("#refreshButton").addEventListener("click", () => refreshAndSave());
  document.querySelector("#backfillButton").addEventListener("click", () => backfillHistory().catch(() => undefined));
  document.querySelector("#autoButton").addEventListener("click", () => toggleAutoRefresh());
}

function updateHistoryLabels() {
  const timeframe = historyTimeframeName();
  const backfillButton = document.querySelector("#backfillButton");
  backfillButton.title = `Sync MT5 ${timeframe} history`;
  backfillButton.querySelector("span").textContent = `Sync ${timeframe}`;
  const latestStamp = document.querySelector("#latestStamp");
  latestStamp.textContent = `MT5 ${timeframe} history, dynamic fair and carry`;
}

function autoLabel(seconds) {
  if (seconds % 60 === 0) return `Auto MT5 ${seconds / 60}m`;
  return `Auto MT5 ${seconds}s`;
}

function startAutoRefresh({ immediate = false } = {}) {
  const button = document.querySelector("#autoButton");
  const seconds = state.config.auto_refresh_seconds || 300;
  if (state.autoTimer) clearInterval(state.autoTimer);
  state.autoTimer = setInterval(() => refreshAndSave({ note: "auto_5m" }), seconds * 1000);
  button.querySelector("span").textContent = autoLabel(seconds);
  button.classList.remove("ghost");
  if (immediate) refreshAndSave({ note: "auto_start_refresh" });
}

function stopAutoRefresh() {
  const button = document.querySelector("#autoButton");
  if (state.autoTimer) clearInterval(state.autoTimer);
  state.autoTimer = null;
  button.querySelector("span").textContent = "Auto MT5 Off";
  button.classList.add("ghost");
}

function toggleAutoRefresh() {
  if (state.autoTimer) {
    stopAutoRefresh();
    return;
  }
  startAutoRefresh({ immediate: true });
}

async function boot() {
  chartDefaults();
  loadTradingCostOverrides();
  loadNetCostControlsState();
  loadCarryInputsState();
  loadCalendarSectionState();
  loadContractEdgeModeState();
  loadSpotFuturesTechState();
  setupActions();
  try {
    await loadConfig();
    await loadCarryInputs();
    await loadTradingCosts();
    updateHistoryLabels();
    let syncError = null;
    if (state.config?.data_source?.startup_sync_history) {
      try {
        await backfillHistory();
      } catch (error) {
        syncError = error;
      }
    }
    await Promise.all([loadHistory(), loadDteAnalysis()]);
    state.latest = null;
    if (state.rows.length === 0) {
      setStatus("partial", "No cached rows");
      renderAll();
    } else {
      renderAll();
    }
    if (syncError) {
      setStatus("partial", `Sync failed: ${syncError.message}`);
    }
    if (state.config.auto_start_refresh) {
      startAutoRefresh({ immediate: false });
    }
  } catch (error) {
    setStatus("error", error.message);
  }
}

document.addEventListener("DOMContentLoaded", boot);
