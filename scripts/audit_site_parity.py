#!/usr/bin/env python3
"""
WorkBuddy Tools — 9-Gate Site Parity & Page Governance Auditor.
Mirrors kaizhu2/workbuddy's audit_site_parity.py standards.
"""
import glob
import json
import os
import re
import subprocess
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from l1_governance import MODULE_SPECS


def read_text(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def main():
    failures = []
    html_files = sorted(glob.glob(os.path.join(REPO_ROOT, "**", "*.html"), recursive=True))
    subpages = [p for p in html_files if os.path.relpath(p, REPO_ROOT) != "index.html"]

    # Gate 1: Unified subpage header & nav
    for p in subpages:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        headers = re.findall(r"<header\b[^>]*>.*?</header>", t, re.S)
        if len(headers) != 1:
            failures.append(f"Gate1({rel}): expected 1 <header>, found {len(headers)}")
            continue
        hd = headers[0]
        if 'class="hd"' not in hd or 'href="../index.html"' not in hd or "<nav" not in hd:
            failures.append(f"Gate1({rel}): missing .hd, ../index.html logo, or <nav>")
        nav_m = re.search(r"<nav\b[^>]*>(.*?)</nav>", hd, re.S)
        if nav_m:
            hrefs = re.findall(r'href="([^"]+)"', nav_m.group(1))
            for h in hrefs:
                if h.startswith("#") or h.startswith("../"):
                    failures.append(f"Gate1({rel}): forbidden nav href '{h}'")

    # Gate 2: Required 7 core unified includes & dark-mode CSS order
    required_assets = [
        "common.css",
        "shared/unified-ui.css",
        "colorscheme.css",
        "theme-dark.css",
        "theme.js",
        "colorscheme.js",
        "shared/l1-governance.js",
    ]
    for p in subpages:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        for asset in required_assets:
            if asset not in t:
                failures.append(f"Gate2({rel}): missing required include '{asset}'")
        idx_dark = t.find("theme-dark.css")
        if idx_dark != -1:
            for m in re.finditer(r"<style\b([^>]*)>", t):
                if 'id="wb-auto-dark"' in m.group(1):
                    continue
                if m.start() > idx_dark:
                    failures.append(f"Gate2({rel}): inline <style> appears AFTER theme-dark.css")
            for m in re.finditer(r'href="([^"]*style\.css[^"]*)"', t):
                if m.start() > idx_dark:
                    failures.append(f"Gate2({rel}): module style.css appears AFTER theme-dark.css")

    # Gate 3: ECharts pages must load shared/unified-echarts.js
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        t = read_text(p)
        if "echarts.min.js" in t and "unified-echarts.js" not in t:
            failures.append(f"Gate3({rel}): loads echarts.min.js without shared/unified-echarts.js")

    # Gate 4: Zero card/KPI ellipsis truncation in module CSS
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.css"), recursive=True):
        rel = os.path.relpath(p, REPO_ROOT).replace("\\", "/")
        if rel in ("common.css", "theme-dark.css", "colorscheme.css", "shared/unified-ui.css"):
            continue
        t = read_text(p)
        if re.search(r"text-overflow\s*:\s*ellipsis", t):
            failures.append(f"Gate4({rel}): found text-overflow: ellipsis in module CSS")

    # Gate 5: Zero WBFetch.json misuse
    for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True) + html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        if "unified-fetch.js" in rel or "echarts.min.js" in rel:
            continue
        t = read_text(p)
        if re.search(r"WBFetch\.json\s*\(", t):
            failures.append(f"Gate5({rel}): uses WBFetch.json() instead of WBFetch.fetchJSON()")

    # Gate 6: Homepage cards registered in L1 governance & updates.json
    idx_path = os.path.join(REPO_ROOT, "index.html")
    idx_t = read_text(idx_path)
    card_ids = re.findall(r'<a[^>]+class="[^"]*\bcard\b[^"]*"[^>]+data-id="([^"]+)"', idx_t)
    gov_json = json.loads(read_text(os.path.join(REPO_ROOT, "shared", "l1-governance.json")))
    upd_json = json.loads(read_text(os.path.join(REPO_ROOT, "updates.json")))
    for cid in card_ids:
        if cid not in MODULE_SPECS:
            failures.append(f"Gate6: card '{cid}' missing from MODULE_SPECS")
        if cid not in gov_json.get("health", {}):
            failures.append(f"Gate6: card '{cid}' missing from shared/l1-governance.json")
        if cid not in upd_json.get("items", {}):
            failures.append(f"Gate6: card '{cid}' missing from updates.json")

    # Gate 7: Zero broken local links in HTML
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT)
        base_dir = os.path.dirname(p)
        t = read_text(p)
        for attr, val in re.findall(r'\b(href|src)="([^"]+)"', t):
            if val.startswith(("http://", "https://", "#", "mailto:", "javascript:", "data:")):
                continue
            clean = val.split("?")[0].split("#")[0]
            if not clean:
                continue
            target = os.path.normpath(os.path.join(base_dir, clean))
            if os.path.isdir(target):
                target = os.path.join(target, "index.html")
            if not os.path.exists(target):
                failures.append(f"Gate7({rel}): broken local {attr}='{val}'")

    # Gate 8: JS syntax check via node --check (Python 3.6-3.12 compatible)
    js_files = [
        p for p in glob.glob(os.path.join(REPO_ROOT, "**", "*.js"), recursive=True)
        if "vendor" not in p
    ]
    for p in js_files:
        rel = os.path.relpath(p, REPO_ROOT).replace("\\", "/")
        proc = subprocess.Popen(["node", "--check", p], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        _, err = proc.communicate()
        if proc.returncode != 0:
            failures.append(f"Gate8({rel}): JS syntax error: {err.decode('utf-8', 'replace').strip()[:200]}")

    # Gate 9: Non-empty HTML (>1000 bytes) & updated_at first key in data JSONs
    for p in html_files:
        if os.path.getsize(p) < 1000:
            failures.append(f"Gate9({os.path.relpath(p, REPO_ROOT)}): HTML < 1000 bytes")
    for mrel in ("cfnd/data/cfnd_meta.json", "seag/data/seag_meta.json", "ftw/data/ftw_index.json", "hs/data/hs_meta.json", "ern/data/ern_index.json", "rv/data/rv_snapshot.json", "mrr/data/mrr_snapshot.json", "eeo/data/eeo_index.json", "gf/data/gf_index.json", "si/data/si_snapshot.json", "fa/data/fa_index.json", "ovdv/data/ovdv_snapshot.json", "wacc/data/wacc_snapshot.json", "most/data/most_snapshot.json", "ycrv/data/ycrv_data.json", "liq/data/liq_data.json", "macro/data/macro_data.json", "fxc/data/fxc_data.json", "clk/data/clk_data.json", "dvd/data/dvd_snapshot.json", "themes/data/themes_snapshot.json"):
        mp = os.path.join(REPO_ROOT, mrel)
        if os.path.exists(mp):
            first_keys = list(json.loads(read_text(mp)).keys())
            if not first_keys or first_keys[0] != "updated_at":
                failures.append(f"Gate9({mrel}): updated_at is not the first top-level key")


    # Gate 10: All scripts/build_*.py must be wired into .github/workflows/*.yml
    wf_all = "\n".join(read_text(w) for w in glob.glob(os.path.join(REPO_ROOT, ".github", "workflows", "*.yml")))
    for bs in sorted(glob.glob(os.path.join(REPO_ROOT, "scripts", "build_*.py"))):
        bn = os.path.basename(bs)
        if bn not in wf_all:
            failures.append(f"Gate10: build script '{bn}' is not wired into any GitHub Actions workflow")

    # Gate 11: Cross-Tool BBG Data Parity, FX Unity & Page Caching Hygiene
    for p in html_files:
        rel = os.path.relpath(p, REPO_ROOT).replace("\\", "/")
        if "no-store" in read_text(p):
            failures.append(f"Gate11({rel}): contains Cache-Control no-store meta tag")
    # Check orphan subpage folders not registered in index.html cards
    card_set = set(card_ids)
    for p in subpages:
        top_dir = os.path.relpath(p, REPO_ROOT).replace("\\", "/").split("/")[0]
        if top_dir not in card_set:
            failures.append(f"Gate11({top_dir}): orphan tool directory not linked on index.html")
    # Cross-tool FX unity: l1-governance.json == rv_snapshot.json == fxc_data.json
    try:
        gov_fx = gov_json.get("fx", {})
        fxc_d = json.loads(read_text(os.path.join(REPO_ROOT, "fxc", "data", "fxc_data.json")))
        rv_d = json.loads(read_text(os.path.join(REPO_ROOT, "rv", "data", "rv_snapshot.json")))
        codes = [x["c"] for x in (fxc_d.get("ccys") or []) if isinstance(x, dict) and "c" in x]
        spot = fxc_d.get("spot", [])
        fxc_usdcny = round(float(spot[codes.index("USD")][codes.index("CNY")]), 4)
        fxc_usdhkd = round(float(spot[codes.index("USD")][codes.index("HKD")]), 4)
        if abs(float(gov_fx.get("USDCNY", 0)) - fxc_usdcny) > 0.01:
            failures.append(f"Gate11(FX): l1-governance USDCNY={gov_fx.get('USDCNY')} != fxc {fxc_usdcny}")
        if abs(float(rv_d.get("fx", {}).get("USDCNY", 0)) - fxc_usdcny) > 0.01:
            failures.append(f"Gate11(FX): rv_snapshot USDCNY={rv_d.get('fx', {}).get('USDCNY')} != fxc {fxc_usdcny}")
        if abs(float(rv_d.get("fx", {}).get("USDHKD", 0)) - fxc_usdhkd) > 0.01:
            failures.append(f"Gate11(FX): rv_snapshot USDHKD={rv_d.get('fx', {}).get('USDHKD')} != fxc {fxc_usdhkd}")
    except Exception as e:
        failures.append(f"Gate11(FX): verification failed: {e}")
    # WACC US Rf == YCRV 10Y live yield
    try:
        ycrv_d = json.loads(read_text(os.path.join(REPO_ROOT, "ycrv", "data", "ycrv_data.json")))
        wacc_d = json.loads(read_text(os.path.join(REPO_ROOT, "wacc", "data", "wacc_snapshot.json")))
        y10 = round(float(ycrv_d["snapshots"]["now"]["vals"][ycrv_d["tenors"].index("10Y")]), 2)
        w_rf = round(float(wacc_d["defaults"]["US"]["rf"]), 2)
        if abs(w_rf - y10) > 0.05:
            failures.append(f"Gate11(WACC): US Rf={w_rf}% != YCRV 10Y={y10}%")
    except Exception as e:
        failures.append(f"Gate11(WACC): verification failed: {e}")
    # SI physical squeeze sanity: low DTC (<0.2d) & low SI (<0.1%) must not score >= 45
    try:
        si_d = json.loads(read_text(os.path.join(REPO_ROOT, "si", "data", "si_snapshot.json")))
        bad_sq = [x["c"] for x in si_d.get("items", []) if (x.get("si") or 0) < 0.1 and (x.get("dtc") or 0) < 0.2 and (x.get("sq") or 0) >= 45]
        if bad_sq:
            failures.append(f"Gate11(SI): {len(bad_sq)} negligible-short stocks scored sq>=45 (e.g. {bad_sq[:3]})")
    except Exception as e:
        failures.append(f"Gate11(SI): verification failed: {e}")
    # OVDV 90D/25D term enrichment & VRP sanity
    try:
        ov_d = json.loads(read_text(os.path.join(REPO_ROOT, "ovdv", "data", "ovdv_snapshot.json")))
        ov_items = ov_d.get("items", [])
        n_ts = sum(1 for x in ov_items if x.get("ts") is not None)
        if ov_items and n_ts < len(ov_items) * 0.5:
            failures.append(f"Gate11(OVDV): term slope coverage too low ({n_ts}/{len(ov_items)})")
    except Exception as e:
        failures.append(f"Gate11(OVDV): verification failed: {e}")

    if failures:
        print(f"AUDIT FAILED ({len(failures)} issues):")
        for f in failures:
            print("  -", f)
        sys.exit(1)
    else:
        print(f"ALL 11 PARITY & BBG ACCURACY GATES PASSED ({len(html_files)} HTML pages, {len(card_ids)} homepage cards, {len(js_files)} JS files).")


if __name__ == "__main__":
    main()
