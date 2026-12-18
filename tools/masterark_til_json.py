#!/usr/bin/env python3
"""
Konverterer Masterark (og evt. DimValg) fra Excel til en JSON-fil, som webappen kan importere.

Brug:
    pip install openpyxl
    python3 tools/masterark_til_json.py MasterarkBiler_2026.xlsx [DimValg.xlsx] > import.json
    npm run import -- import.json 1234

Masterarket forventes at have én række pr. bil med kolonnerne:
Navn, Adresse, DRIVMIDDEL, REG.NR., MODEL, NÆSTE SERVICE SENEST VED KM, NÆSTE SERVICE SENEST INDEN DATO,
VÆRKSTED BESTILT SERVICE/SYN, SENESTE TJEK AF UDSTYR..., VÆRKSTED BESTILT SKADE, SENESTE TJEK FOR SKADER...,
FORHANDLER / VÆRKSTED, DÆK, JANUAR-KM, JANUAR-DATO, ... DECEMBER-KM, DECEMBER-DATO
"""
import datetime as dt
import json
import sys
from collections import Counter, defaultdict

import openpyxl

MDR = ["JANUAR", "FEBRUAR", "MARTS", "APRIL", "MAJ", "JUNI", "JULI", "AUGUST", "SEPTEMBER", "OKTOBER", "NOVEMBER", "DECEMBER"]
MDR_NR = {m.lower(): i + 1 for i, m in enumerate(MDR)}
DIM_KATEGORI = {"model": "model", "værksted": "vaerksted", "drivmiddel": "drivmiddel"}


def norm(s):
    return " ".join(str(s or "").replace("\n", " ").split()).upper()


def find_col(headers, *starts):
    for i, h in enumerate(headers):
        for s in starts:
            if h.startswith(s):
                return i
    return None


def to_date(v):
    if isinstance(v, dt.datetime):
        return v.date().isoformat()
    if isinstance(v, dt.date):
        return v.isoformat()
    if isinstance(v, str) and v.strip():
        s = v.strip()
        for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d.%m.%Y", "%d/%m/%Y", "%Y-%m-%d %H:%M:%S"):
            try:
                return dt.datetime.strptime(s, fmt).date().isoformat()
            except ValueError:
                pass
    return None


def to_int(v):
    if v is None or v == "":
        return None
    try:
        return int(float(str(v).replace(".", "").replace(" ", "").replace(",", ".")))
    except ValueError:
        return None


def text(v):
    s = str(v).strip() if v is not None else ""
    return s or None


def main():
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        sys.exit(1)
    wb = openpyxl.load_workbook(sys.argv[1], data_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    headers = [norm(h) for h in rows[0]]
    col = {
        "navn": find_col(headers, "NAVN"),
        "adresse": find_col(headers, "ADRESSE"),
        "drivmiddel": find_col(headers, "DRIVMIDDEL"),
        "regnr": find_col(headers, "REG"),
        "model": find_col(headers, "MODEL"),
        "service_km": find_col(headers, "NÆSTE SERVICE SENEST VED KM", "NÆSTE SERVICE KM"),
        "service_dato": find_col(headers, "NÆSTE SERVICE SENEST INDEN DATO", "NÆSTE SERVICE DATO"),
        "service_bestilt": find_col(headers, "VÆRKSTED BESTILT SERVICE"),
        "udstyr": find_col(headers, "SENESTE TJEK AF UDSTYR"),
        "skade_bestilt": find_col(headers, "VÆRKSTED BESTILT SKADE"),
        "skadetjek": find_col(headers, "SENESTE TJEK FOR SKADER"),
        "vaerksted": find_col(headers, "FORHANDLER"),
        "daek": find_col(headers, "DÆK"),
    }
    if col["regnr"] is None:
        sys.exit("Kunne ikke finde kolonnen REG.NR. i første ark")
    maaned_cols = {}
    for i, m in enumerate(MDR):
        k, d = find_col(headers, m + "-KM"), find_col(headers, m + "-DATO")
        if k is not None or d is not None:
            maaned_cols[i + 1] = (k, d)

    get = lambda r, k: r[col[k]] if col[k] is not None and col[k] < len(r) else None
    biler = []
    aar_counter = Counter()
    for r in rows[1:]:
        regnr = text(get(r, "regnr"))
        if not regnr:
            continue
        vaske = []
        for md, (kc, dc) in maaned_cols.items():
            km = to_int(r[kc]) if kc is not None else None
            dato = to_date(r[dc]) if dc is not None else None
            if dato:
                aar_counter[dato[:4]] += 1
            if km is None and not dato:
                continue
            vaske.append({"md": md, "km": km, "dato": dato})
        udstyr_md = MDR_NR.get(str(get(r, "udstyr") or "").strip().lower())
        skade_md = MDR_NR.get(str(get(r, "skadetjek") or "").strip().lower())
        sb = get(r, "skade_bestilt")
        biler.append({
            "regnr": regnr.upper().replace(" ", ""),
            "ansvarlig": text(get(r, "navn")),
            "adresse": text(get(r, "adresse")),
            "drivmiddel": text(get(r, "drivmiddel")),
            "model": text(get(r, "model")),
            "vaerksted": text(get(r, "vaerksted")),
            "daek": (text(get(r, "daek")) or "").capitalize() or None,
            "service_km": to_int(get(r, "service_km")),
            "service_dato": to_date(get(r, "service_dato")),
            "service_bestilt": to_date(get(r, "service_bestilt")),
            "skade_bestilt": str(sb or "").strip().lower() in ("ja", "x", "1", "true"),
            # Adresser med "(VASK HVER 2. MÅNED)" får vaskeinterval 2
            "vask_interval": 2 if "HVER 2. MÅNED" in norm(get(r, "adresse")) else 1,
            "_udstyr_md": udstyr_md,
            "_skade_md": skade_md,
            "vaske": vaske,
        })

    aar = int(aar_counter.most_common(1)[0][0]) if aar_counter else dt.date.today().year
    for b in biler:
        for w in b["vaske"]:
            if not w["dato"]:  # km uden dato: læg vasken midt i måneden
                w["dato"] = f"{aar}-{w['md']:02d}-15"
            md = int(w["dato"][5:7])
            w["udstyr_ok"] = bool(b["_udstyr_md"] and md <= b["_udstyr_md"])
            w["skadetjek_ok"] = bool(b["_skade_md"] and md <= b["_skade_md"])
            del w["md"]
        del b["_udstyr_md"], b["_skade_md"]

    lister = defaultdict(list)
    # Model -> mest brugte drivmiddel (bruges til at forudfylde drivmiddel, når en ny bil oprettes)
    model_driv = defaultdict(Counter)
    for b in biler:
        if b["model"] and b["drivmiddel"]:
            model_driv[b["model"]][b["drivmiddel"]] += 1
    if len(sys.argv) > 2:
        dim = openpyxl.load_workbook(sys.argv[2], data_only=True).worksheets[0]
        for emne, valg in dim.iter_rows(min_row=2, max_col=2, values_only=True):
            kat = DIM_KATEGORI.get(str(emne or "").strip().lower())
            if kat and valg:
                lister[kat].append({"value": str(valg).strip()})
    for kat, felt in (("model", "model"), ("vaerksted", "vaerksted"), ("drivmiddel", "drivmiddel"), ("adresse", "adresse")):
        kendte = {v["value"] for v in lister[kat]}
        for b in biler:
            if b[felt] and b[felt] not in kendte:
                lister[kat].append({"value": b[felt]})
                kendte.add(b[felt])
    for v in lister["model"]:
        if model_driv[v["value"]]:
            v["extra"] = model_driv[v["value"]].most_common(1)[0][0]

    json.dump({"lister": lister, "biler": biler}, sys.stdout, ensure_ascii=False, indent=1)
    print(f"{len(biler)} biler fundet (år {aar}).", file=sys.stderr)


if __name__ == "__main__":
    main()
