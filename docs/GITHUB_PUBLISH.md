# Publish To GitHub

The repository is prepared locally. Real data and secrets are ignored by Git.

## Option A: GitHub CLI

Install GitHub CLI, then authenticate:

```powershell
gh auth login
```

Create a private repository and push:

```powershell
gh repo create arbitrage-gold --private --source . --remote origin --push
```

If the remote already exists:

```powershell
git remote add origin https://github.com/<your-user>/arbitrage-gold.git
git push -u origin main
```

## Option B: GitHub Desktop

1. Open GitHub Desktop.
2. Add existing repository.
3. Choose this project folder.
4. Publish repository.
5. Choose Private first.

## Option C: Source ZIP

Use:

```text
dist/arbitrage-gold-source.zip
```

This ZIP is generated from Git and excludes ignored files such as `data/`, `.env`, logs, cache files, and Excel workbooks.

