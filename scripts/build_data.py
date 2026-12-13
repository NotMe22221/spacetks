#!/usr/bin/env python3
"""
ExoHunter data builder: pulls REAL data from NASA's public archives.

  data/catalog.json   every confirmed exoplanet from the NASA Exoplanet Archive
                      (pscomppars, via the free TAP API), joined with Kepler/K2
                      IDs and the TESS sectors in which MAST holds a 2-minute
                      light curve for each host star.
  data/curves/*.json  real TESS / Kepler / K2 light curves (PDCSAP flux) for
                      featured stars and the false-alarm gallery, downloaded
                      from MAST's public bucket and lightly binned. The app uses
                      these instantly / offline; online it streams any star's
                      light curve live from MAST itself.

Usage:
  python3 scripts/build_data.py            # catalog + curves
  python3 scripts/build_data.py --catalog  # catalog only (what the nightly job runs)
  python3 scripts/build_data.py --curves   # curves only
  python3 scripts/build_data.py --curves --only algol,kepler-22   # rebuild a few saved curves

Only needs Python 3.9+ and numpy.
"""
import argparse, json, math, os, re, sys, time, datetime as dt
import urllib.request, urllib.parse, urllib.error
import concurrent.futures as cf
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CURVES = os.path.join(DATA, "curves")

TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"
MAST = "https://mast.stsci.edu/api/v0/invoke"
S3 = "https://stpubdata.s3.amazonaws.com"
SESAME = "https://cds.unistra.fr/cgi-bin/nph-sesame/-oxpIF/S?"
HDRS = {"User-Agent": "ExoHunter-data-builder/1.0 (+static site; public data)"}

TESS_OFF, KEP_OFF = 2457000.0, 2454833.0


# ----------------------------------------------------------------- http
def http(url, data=None, timeout=180, tries=5, headers=None):
    h = dict(HDRS)
    if headers:
        h.update(headers)
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                raise
            if i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(1.5 * 2 ** i)


def tap(query):
    url = TAP + "?" + urllib.parse.urlencode({"query": query, "format": "json"})
    return json.loads(http(url, timeout=400))


def mast(request):
    body = urllib.parse.urlencode({"request": json.dumps(request)}).encode()
    return json.loads(http(MAST, data=body, timeout=400,
                           headers={"Content-Type": "application/x-www-form-urlencoded"}))


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ----------------------------------------------------------------- helpers
def sig(x, n=4):
    """round to n significant figures (keeps JSON small)"""
    if x is None:
        return None
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(x):
        return None
    if x == 0:
        return 0
    d = n - int(math.floor(math.log10(abs(x)))) - 1
    v = round(x, max(d, 0)) if d >= 0 else round(x, d)
    return int(v) if float(v).is_integer() and abs(v) < 1e15 else v


def slug(s):
    s = s.lower().replace("'", "")
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


# ----------------------------------------------------------------- catalog
COLS = ("pl_name,hostname,hd_name,hip_name,tic_id,sy_pnum,sy_snum,cb_flag,"
        "discoverymethod,disc_year,disc_facility,disc_telescope,"
        "pl_orbper,pl_orbpererr1,pl_tranmid,pl_tranmiderr1,pl_trandur,pl_trandep,pl_ratror,pl_imppar,"
        "pl_orbsmax,pl_rade,pl_bmasse,pl_bmassprov,pl_eqt,pl_insol,pl_orbeccen,pl_dens,"
        "tran_flag,pl_nobs_jwst_tran,pl_controv_flag,"
        "st_spectype,st_teff,st_rad,st_mass,st_age,st_met,st_logg,st_rotp,st_dens,"
        "sy_dist,sy_vmag,sy_tmag,sy_kepmag,ra,dec")

FIELDS = ["n", "h", "hd", "hip", "tic", "pn", "sn", "cb", "m", "y", "fac", "tel",
          "P", "Pe", "T0", "T0e", "D", "dep", "k", "b", "a", "R", "M", "Mp", "Teq", "S", "e", "dens",
          "tr", "jw", "contr", "spt", "Ts", "Rs", "Ms", "age", "met", "logg", "rot", "sd",
          "d", "V", "Tm", "Km", "ra", "dec", "kic", "koi", "epic", "k2c", "rel"]


def build_catalog():
    log("TAP: pscomppars ...")
    rows = tap(f"select {COLS} from pscomppars order by hostname, pl_name")
    log(f"  {len(rows)} planets")

    log("TAP: release dates (ps) ...")
    rel = {r["pl_name"]: r["rd"] for r in tap("select pl_name, min(releasedate) as rd from ps group by pl_name")}

    log("TAP: keplernames / k2pandc ...")
    kep = {}
    for r in tap("select kepid,koi_name,pl_name from keplernames"):
        if r.get("pl_name"):
            kep[r["pl_name"]] = (int(r["kepid"]), r.get("koi_name"))
    k2 = {}
    for r in tap("select pl_name,epic_hostname,k2_campaigns from k2pandc where default_flag=1 and disposition='CONFIRMED'"):
        e = r.get("epic_hostname") or ""
        m = re.search(r"(\d{9})", e)
        if m:
            camps = [c.strip() for c in str(r.get("k2_campaigns") or "").split(",") if c.strip()]
            k2[r["pl_name"]] = (int(m.group(1)), camps)

    methods, facs, tels = [], [], []

    def idx(lst, v):
        if v is None:
            return None
        if v not in lst:
            lst.append(v)
        return lst.index(v)

    out = []
    for r in rows:
        name = r["pl_name"]
        tic = r.get("tic_id")
        tic = int(re.sub(r"\D", "", tic)) if tic and re.sub(r"\D", "", tic) else None
        kic, koi = kep.get(name, (None, None))
        if koi:
            koi = "KOI-" + koi.lstrip("K").lstrip("0").split(".")[0] if koi.startswith("K") else koi
        epic, k2c = k2.get(name, (None, None))
        dep = r.get("pl_trandep")  # percent
        out.append([
            name, r["hostname"], r.get("hd_name") or None, r.get("hip_name") or None, tic,
            r.get("sy_pnum"), r.get("sy_snum"), r.get("cb_flag") or 0,
            idx(methods, r.get("discoverymethod")), r.get("disc_year"),
            idx(facs, r.get("disc_facility")), idx(tels, r.get("disc_telescope")),
            r.get("pl_orbper"), sig(r.get("pl_orbpererr1"), 3), r.get("pl_tranmid"), sig(r.get("pl_tranmiderr1"), 3),
            sig(r.get("pl_trandur"), 4), sig(dep, 4), sig(r.get("pl_ratror"), 4), sig(r.get("pl_imppar"), 3),
            sig(r.get("pl_orbsmax"), 4), sig(r.get("pl_rade"), 4), sig(r.get("pl_bmasse"), 4), 1 if "sin" in (r.get("pl_bmassprov") or "").lower() else 0,
            sig(r.get("pl_eqt"), 4), sig(r.get("pl_insol"), 4), sig(r.get("pl_orbeccen"), 3), sig(r.get("pl_dens"), 3),
            r.get("tran_flag") or 0, r.get("pl_nobs_jwst_tran") or 0, r.get("pl_controv_flag") or 0,
            r.get("st_spectype") or None, sig(r.get("st_teff"), 4), sig(r.get("st_rad"), 4), sig(r.get("st_mass"), 4),
            sig(r.get("st_age"), 3), sig(r.get("st_met"), 3), sig(r.get("st_logg"), 3), sig(r.get("st_rotp"), 4),
            sig(r.get("st_dens"), 4),
            sig(r.get("sy_dist"), 5), sig(r.get("sy_vmag"), 4), sig(r.get("sy_tmag"), 4), sig(r.get("sy_kepmag"), 4),
            sig(r.get("ra"), 8), sig(r.get("dec"), 8),
            kic, koi, epic, ",".join(k2c) if k2c else None, rel.get(name),
        ])

    # ---- TESS 2-minute light curves held by MAST, per host TIC
    tics = sorted({row[4] for row in out if row[4]})
    log(f"MAST: TESS SPOC 2-min light curves for {len(tics)} host stars ...")
    sectors, per_tic = {}, {}

    def q(batch):
        req = {"service": "Mast.Caom.Filtered", "format": "json", "pagesize": 200000, "page": 1,
               "params": {"columns": "obs_id,target_name,sequence_number,t_min,t_max,dataURL",
                          "filters": [{"paramName": "obs_collection", "values": ["TESS"]},
                                      {"paramName": "dataproduct_type", "values": ["timeseries"]},
                                      {"paramName": "provenance_name", "values": ["SPOC"]},
                                      {"paramName": "target_name", "values": [str(t) for t in batch]}]}}
        return mast(req).get("data", [])

    batches = [tics[i:i + 250] for i in range(0, len(tics), 250)]
    with cf.ThreadPoolExecutor(4) as ex:
        for res in ex.map(q, batches):
            for d in res:
                url = d.get("dataURL") or ""
                m = re.search(r"(tess\d{13})-s(\d{4})-(\d{16})-(\d{4})-s_lc\.fits$", url)
                if not m:
                    continue
                ts, sec, tic, scid = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
                if sec >= 1000:  # special engineering products, not survey sectors
                    continue
                per_tic.setdefault(tic, set()).add(sec)
                s = sectors.setdefault(sec, {"ids": {}, "t0": 1e9, "t1": -1e9})
                s["ids"][(ts, scid)] = s["ids"].get((ts, scid), 0) + 1
                s["t0"] = min(s["t0"], d["t_min"] - 56999.5)  # MJD -> BTJD
                s["t1"] = max(s["t1"], d["t_max"] - 56999.5)
    sec_table = {}
    for sec, s in sorted(sectors.items()):
        (ts, scid), _ = max(s["ids"].items(), key=lambda kv: kv[1])
        sec_table[str(sec)] = [ts, scid, round(s["t0"], 3), round(s["t1"], 3)]
    hosts = {}
    for row in out:
        if row[4] and row[4] in per_tic and row[1] not in hosts:
            hosts[row[1]] = sorted(per_tic[row[4]])
    log(f"  {len(hosts)} hosts have TESS 2-min data across {len(sec_table)} sectors")

    cat = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "NASA Exoplanet Archive (pscomppars, ps, keplernames, k2pandc) via TAP; TESS coverage via MAST",
        "fields": FIELDS, "methods": methods, "facilities": facs, "telescopes": tels,
        "tess": {"sectors": sec_table, "hosts": hosts},
        "kepler": {"quarters": KEPLER_QUARTERS},
        "rows": out,
    }
    os.makedirs(DATA, exist_ok=True)
    path = os.path.join(DATA, "catalog.json")
    with open(path, "w") as f:
        # one record per line: diff-friendly for the nightly commit
        head = {k: v for k, v in cat.items() if k != "rows"}
        f.write(json.dumps(head, separators=(",", ":"))[:-1] + ',"rows":[\n')
        f.write(",\n".join(json.dumps(r, separators=(",", ":")) for r in out))
        f.write("\n]}\n")
    log(f"wrote {path} ({os.path.getsize(path)/1e6:.2f} MB)")
    return cat


# Kepler long-cadence files: timestamp -> quarter, and each quarter's BKJD span.
# (Fixed by the Kepler mission; read once from file headers on MAST.)
KEPLER_QUARTERS = {
    "2009131105131": [0, 120.53, 130.26], "2009166043257": [1, 131.5, 164.99],
    "2009259160929": [2, 169.51, 258.48], "2009350155506": [3, 260.21, 349.51],
    "2010009091648": [4, 352.37, 373.23], "2010078095331": [4, 352.37, 442.21],
    "2010174085026": [5, 443.48, 538.17], "2010265121752": [6, 539.44, 629.31],
    "2010355172524": [7, 630.16, 719.56], "2011073133259": [8, 735.35, 802.35],
    "2011177032512": [9, 808.51, 905.94], "2011271113734": [10, 906.84, 1000.28],
    "2012004120508": [11, 1001.2, 1098.34], "2012088054726": [12, 1099.4, 1182.03],
    "2012179063303": [13, 1182.73, 1273.07], "2012277125453": [14, 1274.13, 1371.33],
    "2013011073258": [15, 1373.48, 1471.15], "2013098041711": [16, 1472.09, 1557.97],
    "2013131215648": [17, 1559.22, 1591.01],
}


# ----------------------------------------------------------------- FITS (minimal BINTABLE reader)
def _header(buf, pos):
    cards = {}
    while True:
        block = buf[pos:pos + 2880]
        if len(block) < 2880:
            raise ValueError("truncated FITS header")
        pos += 2880
        for i in range(36):
            card = block[i * 80:(i + 1) * 80].decode("ascii", "replace")
            key = card[:8].strip()
            if key == "END":
                return cards, pos
            if card[8:10] != "= ":
                continue
            v = card[10:].strip()
            if v.startswith("'"):
                j = v.find("'", 1)
                cards[key] = v[1:j].strip()
            else:
                v = v.split("/")[0].strip()
                try:
                    cards[key] = int(v)
                except ValueError:
                    try:
                        cards[key] = float(v)
                    except ValueError:
                        cards[key] = v
    return cards, pos


def read_lc_fits(buf):
    h0, pos = _header(buf, 0)
    n = 1 if h0.get("NAXIS", 0) else 0
    for i in range(h0.get("NAXIS", 0)):
        n *= h0.get(f"NAXIS{i+1}", 0)
    pos += ((n * abs(h0.get("BITPIX", 8)) // 8 + 2879) // 2880) * 2880
    h1, pos = _header(buf, pos)
    tmap = {"D": ">f8", "E": ">f4", "J": ">i4", "I": ">i2", "K": ">i8", "B": "u1", "L": "S1"}
    names, formats, offsets, off = [], [], [], 0
    for i in range(1, h1["TFIELDS"] + 1):
        tf = h1[f"TFORM{i}"].strip()
        m = re.match(r"(\d*)([A-Z])", tf)
        rep = int(m.group(1) or 1)
        code = m.group(2)
        if code == "A":
            fmt, size = f"S{rep}", rep
        else:
            base = tmap[code]
            size = np.dtype(base).itemsize * rep
            fmt = base if rep == 1 else (base, (rep,))
        names.append(h1[f"TTYPE{i}"].strip())
        formats.append(fmt)
        offsets.append(off)
        off += size
    dtype = np.dtype({"names": names, "formats": formats, "offsets": offsets, "itemsize": h1["NAXIS1"]})
    tab = np.frombuffer(buf, dtype=dtype, count=h1["NAXIS2"], offset=pos)
    return h0, h1, tab


def lc_from_fits(buf, mission):
    h0, h1, tab = read_lc_fits(buf)
    t = tab["TIME"].astype(float)
    f = tab["PDCSAP_FLUX"].astype(float)
    qcol = "QUALITY" if "QUALITY" in tab.dtype.names else "SAP_QUALITY"
    q = tab[qcol].astype(int)
    cx = tab["MOM_CENTR1"].astype(float) if "MOM_CENTR1" in tab.dtype.names else np.full_like(t, np.nan)
    cy = tab["MOM_CENTR2"].astype(float) if "MOM_CENTR2" in tab.dtype.names else np.full_like(t, np.nan)
    ok = np.isfinite(t) & np.isfinite(f) & ((q & 175) == 0)  # 175 = default quality bitmask
    t, f, cx, cy = t[ok], f[ok], cx[ok], cy[ok]
    f = f / np.nanmedian(f)
    return t, f, cx, cy, h0, h1


def bin_lc(t, f, cx, cy, width):
    """mean-bin onto a fixed grid of `width` days; returns grid index, values"""
    k = np.floor((t - t[0]) / width).astype(int)
    uk, inv, cnt = np.unique(k, return_inverse=True, return_counts=True)

    def mean(v):
        good = np.isfinite(v)
        s = np.bincount(inv, weights=np.where(good, v, 0), minlength=len(uk))
        c = np.bincount(inv, weights=good.astype(float), minlength=len(uk))
        with np.errstate(invalid="ignore", divide="ignore"):
            return s / c
    return uk, mean(f), mean(cx), mean(cy), cnt


def encode_curve(meta, t, f, cx, cy, cad_days, t0):
    """compact JSON: grid steps (delta-coded), flux in ppm, centroid in 1e-4 px"""
    k = np.round((t - t0) / cad_days).astype(int)
    dk = np.diff(np.concatenate([[0], k])).tolist()
    ppm = np.round((f - 1) * 1e6).astype(int).tolist()
    mx, my = np.nanmedian(cx), np.nanmedian(cy)
    ex = [None if not np.isfinite(v) else int(round((v - mx) * 1e4)) for v in cx]
    ey = [None if not np.isfinite(v) else int(round((v - my) * 1e4)) for v in cy]
    has_c = sum(v is not None for v in ex) > 0.5 * len(ex)
    d = dict(meta)
    d.update({"t0": round(float(t0), 6), "cad": cad_days, "n": len(dk), "dk": dk, "f": ppm})
    if has_c:
        d.update({"cx": ex, "cy": ey})
    return d


# ----------------------------------------------------------------- featured stars
# Hosts where we compared the missions in the app and one shows the planets clearly better.
# (Elsewhere the observation with the most predicted transits wins.)
PREFER = {
    "GJ 9827": "TESS", "K2-3": "TESS", "K2-33": "TESS", "K2-138": "TESS", "K2-229": "TESS", "K2-25": "TESS",
}

FEATURED = [
    # TESS / ground-survey classics
    "HD 209458", "HD 189733", "WASP-12", "WASP-18", "WASP-19", "WASP-33", "WASP-39", "WASP-43", "WASP-76",
    "WASP-121", "WASP-17", "WASP-4", "WASP-107", "WASP-189", "WASP-103", "WASP-80", "WASP-69", "WASP-62",
    "WASP-126", "WASP-47", "KELT-9", "KELT-11", "KELT-1", "HAT-P-7", "HAT-P-11", "HAT-P-32", "HAT-P-26",
    "XO-3", "TrES-1", "TrES-3", "Qatar-1", "GJ 1214", "GJ 436", "GJ 3470", "55 Cnc", "HD 219134", "HD 39091",
    "LHS 3844", "LTT 1445 A", "L 98-59", "LP 791-18", "TOI-700", "TOI-270", "TOI-178", "TOI-561", "TOI-849",
    "AU Mic", "DS Tuc A", "LHS 1140", "GJ 357", "GJ 486", "Gliese 12", "HIP 67522", "TOI-1136", "TOI-2109",
    "HD 21749", "HD 110082", "TOI-1452", "TOI-715", "TOI-1231", "TOI-3884", "TOI-1338 A", "TOI-216", "TOI-1130",
    "TOI-451", "GJ 9827", "HD 260655", "Wolf 503", "HD 3167", "TOI-125", "HD 63433", "HD 108236", "HD 136352",
    "HD 15337", "TOI-1260", "WD 1856+534", "TOI-2257", "TOI-1235", "K2-18", "K2-141", "TRAPPIST-1", "K2-3",
    "K2-33", "K2-100", "K2-138", "K2-229", "K2-25", "HD 106315", "TOI-1685", "TOI-6894", "TOI-4600",
    # Kepler classics
    "Kepler-10", "Kepler-11", "Kepler-16", "Kepler-22", "Kepler-62", "KOI-351", "Kepler-186", "Kepler-452",
    "Kepler-444", "Kepler-36", "Kepler-37", "Kepler-69", "Kepler-78", "Kepler-7", "Kepler-12", "Kepler-17",
    "Kepler-1625", "Kepler-47", "Kepler-34", "Kepler-35", "Kepler-9", "Kepler-138", "Kepler-296", "Kepler-442",
    "Kepler-1649", "Kepler-1647", "Kepler-5", "Kepler-6", "Kepler-8", "Kepler-4", "TrES-2", "Kepler-13",
    "Kepler-41", "Kepler-76", "Kepler-91", "Kepler-51", "Kepler-80", "Kepler-1520", "Kepler-102", "Kepler-39",
    "Kepler-14", "Kepler-15", "Kepler-18", "Kepler-19", "Kepler-20", "Kepler-25", "Kepler-30", "Kepler-56",
    "Kepler-1658", "Kepler-411", "Kepler-1708",
]

# Real stars whose dips are NOT planets (the false-alarm gallery)
FALSE_ALARMS = [
    {"id": "algol", "name": "Algol", "q": "Algol", "aka": ["Beta Persei", "bet Per", "HD 19356", "HIP 14576", "Demon Star"],
     "kind": "eb", "label": "Eclipsing binary",
     "blurb": "The 'Demon Star'. Every 2.87 days its dim companion star passes in front of it, and to the eye the system drops to about a third of its usual brightness (TESS's redder light sees shallower dips). Far too deep to be a planet."},
    {"id": "beta-lyrae", "name": "Beta Lyrae", "q": "Beta Lyrae", "aka": ["Sheliak", "bet Lyr", "HD 174638"],
     "kind": "eb", "label": "Semi-detached binary",
     "blurb": "Two stars so close that one is pulling gas off the other. The brightness never stops changing, and the two alternating dips have different depths: an eclipsing-binary giveaway. It is so bright that it saturates TESS's camera, so its light curve is a little rough."},
    {"id": "rr-lyrae", "name": "RR Lyrae", "q": "RR Lyrae", "aka": ["RR Lyr", "HD 182989"],
     "kind": "puls", "label": "Pulsating star",
     "blurb": "This star swells and shrinks every 13.6 hours. The brightness rises sharply and fades slowly, a saw-tooth that no planet could cause."},
    {"id": "boyajians-star", "name": "Boyajian's Star", "q": "KIC 8462852", "aka": ["Tabby's Star", "KIC 8462852", "TYC 3162-665-1"],
     "kind": "odd", "label": "Mystery dimming",
     "blurb": "Kepler caught it fading by up to 22% at irregular times. The dips never repeat on a schedule, so it isn't an orbiting planet. Dust is the leading explanation."},
    {"id": "kic-5095269", "name": "KIC 5095269", "q": "KIC 5095269", "aka": [],
     "kind": "eb", "label": "Eclipsing binary",
     "blurb": "Also called Kepler-1660. Two stars eclipse each other every 18.6 days: deep, sharp, perfectly regular dips that come from stars, not planets. A giant planet does circle both stars, but it never passes in front of them. It was found from the tiny delays it causes in these eclipses."},
    {"id": "kic-10544976", "name": "KIC 10544976", "q": "KIC 10544976", "aka": [],
     "kind": "eb", "label": "Eclipsing binary with a white dwarf",
     "blurb": "A red dwarf and a white dwarf orbit each other in under 10 hours. Kepler sees deep, short eclipses that are far too large to be a planet."},
]


def resolve_sesame(name):
    xml = http(SESAME + urllib.parse.quote(name), timeout=60).decode("utf-8", "replace")
    def g(tag):
        m = re.search(rf"<{tag}>([^<]+)</{tag}>", xml)
        return m.group(1) if m else None
    aliases = re.findall(r"<alias>([^<]+)</alias>", xml)
    tic = next((int(a.split()[1]) for a in aliases if a.startswith("TIC ")), None)
    kic = next((int(a.split()[1]) for a in aliases if a.startswith("KIC ")), None)
    plx = re.search(r"<plx><v>([^<]+)</v>", xml)
    vmag = re.search(r'<mag band="V">\s*<v>([^<]+)</v>', xml)
    return {"ra": float(g("jradeg")) if g("jradeg") else None, "dec": float(g("jdedeg")) if g("jdedeg") else None,
            "otype": g("otype"), "spt": g("spType"), "tic": tic, "kic": kic,
            "dist": round(1000 / float(plx.group(1)), 1) if plx and float(plx.group(1)) > 0 else None,
            "V": float(vmag.group(1)) if vmag else None, "simbad": g("oname")}


def tess_url(tic, sec, sectab):
    ts, scid = sectab[str(sec)][:2]
    t16 = f"{tic:016d}"
    return (f"{S3}/tess/public/tid/s{sec:04d}/{t16[0:4]}/{t16[4:8]}/{t16[8:12]}/{t16[12:16]}/"
            f"{ts}-s{sec:04d}-{t16}-{scid}-s_lc.fits")


def s3_list(prefix):
    xml = http(f"{S3}/?list-type=2&prefix={urllib.parse.quote(prefix)}", timeout=60).decode()
    return re.findall(r"<Key>([^<]+)</Key>", xml)


def kepler_files(kic):
    k9 = f"{kic:09d}"
    keys = s3_list(f"kepler/public/lightcurves/{k9[:4]}/{k9}/")
    out = []
    for key in keys:
        m = re.search(r"kplr\d{9}-(\d{13})_llc\.fits$", key)
        if m and m.group(1) in KEPLER_QUARTERS:
            out.append((KEPLER_QUARTERS[m.group(1)], f"{S3}/{key}"))
    return out  # [([q,t0,t1], url)]


def k2_files(epic, camps):
    e = f"{epic:09d}"
    out = []
    for c in camps:
        c = re.sub(r"\D", "", c)
        if not c:
            continue
        for cdir in ([f"c{c}"] + ([f"c{c}1", f"c{c}2"] if c in ("9", "10", "11") else [])):
            for key in s3_list(f"k2/public/lightcurves/{cdir}/{e[:4]}00000/{e[4:6]}000/ktwo{e}-"):
                if key.endswith("_llc.fits"):
                    out.append((c, f"{S3}/{key}"))
    return out


def n_transits(P, T0, t_lo, t_hi):
    if not P or not T0 or P <= 0:
        return 0
    return max(0, math.floor((t_hi - T0) / P) - math.ceil((t_lo - T0) / P) + 1)


def planet_weight(pl, F):
    dep = pl[F["dep"]]
    if dep:
        d = dep / 100.0
    elif pl[F["R"]] and pl[F["Rs"]]:
        d = (pl[F["R"]] / 109.1 / pl[F["Rs"]]) ** 2
    else:
        d = 1e-3
    return math.sqrt(max(d, 1e-6))


def choose_and_fetch(host, planets, F, cat, prefer=None):
    """Pick the TESS sector / Kepler quarter / K2 campaign showing the most transits; download + encode."""
    sectab = cat["tess"]["sectors"]
    cands = []  # (score, mission, label, url, toff)
    tr = [p for p in planets if p[F["tr"]] and p[F["P"]] and p[F["T0"]]]
    kic = next((p[F["kic"]] for p in planets if p[F["kic"]]), None)
    tic = planets[0][F["tic"]]
    epic = next((p[F["epic"]] for p in planets if p[F["epic"]]), None)
    if kic:
        for (q, a, b), url in kepler_files(kic):
            s = sum(n_transits(p[F["P"]], p[F["T0"]], a + KEP_OFF, b + KEP_OFF) * planet_weight(p, F) for p in tr)
            cands.append((s * 3 + (b - a) / 1000.0, "Kepler", f"Quarter {q}", url, KEP_OFF))
    if tic and host in cat["tess"]["hosts"]:
        for sec in cat["tess"]["hosts"][host]:
            a, b = sectab[str(sec)][2:4]
            s = sum(n_transits(p[F["P"]], p[F["T0"]], a + TESS_OFF, b + TESS_OFF) * planet_weight(p, F) for p in tr)
            cands.append((s + sec / 1e4, "TESS", f"Sector {sec}", tess_url(tic, sec, sectab), TESS_OFF))
    if epic and (not cands or max(c[0] for c in cands) < 1):
        camps = (next((p[F["k2c"]] for p in planets if p[F["k2c"]]), "") or "").split(",")
        for c, url in k2_files(epic, camps):
            cands.append((1.0, "K2", f"Campaign {c}", url, KEP_OFF))
    if prefer:
        cands = [c for c in cands if c[1] == prefer] or cands
    if not cands:
        return None
    cands.sort(key=lambda c: -c[0])
    fallback = None
    for score, mission, label, url, toff in cands[:5]:
        try:
            buf = http(url, timeout=300)
        except Exception as e:
            log(f"   ! {url}: {e}")
            continue
        got = (mission, label, url, toff, buf)
        if not tr:
            return got
        # a predicted transit can fall in a data gap: make sure at least one is really in the data
        t = lc_from_fits(buf, mission)[0]
        seen = pred = 0
        for p in tr:
            P, T0, D = p[F["P"]], p[F["T0"]] - toff, (p[F["D"]] or 3) / 24
            for k in range(math.ceil((t[0] - T0) / P), math.floor((t[-1] - T0) / P) + 1):
                tc = T0 + k * P
                pred += 1
                seen += int(np.sum(np.abs(t - tc) < max(D / 2, 0.04)) >= 3)
        if seen or not pred:
            return got
        log(f"   ({label}: predicted transits fall in data gaps, trying the next)")
        fallback = fallback or got
    return fallback


def process_curve(meta, mission, label, url, toff, buf):
    t, f, cx, cy, h0, h1 = lc_from_fits(buf, mission)
    if mission == "TESS":
        width = 10.0 / 1440.0
        k, fb, cxb, cyb, cnt = bin_lc(t, f, cx, cy, width)
        good = cnt >= 2
        tb = t[0] + (k + 0.5) * width
        t, f, cx, cy = tb[good], fb[good], cxb[good], cyb[good]
        cad = round(width, 8)
    else:
        cad = 0.0204336  # Kepler/K2 long cadence (29.4 min)
    meta = dict(meta)
    meta.update({"mission": mission, "seg": label, "src": url, "toff": toff,
                 "tsys": "BTJD" if mission == "TESS" else "BKJD"})
    return encode_curve(meta, t, f, cx, cy, cad, t[0])


def sparkline(curve, n=72):
    f = np.array(curve["f"], dtype=float)
    if len(f) < n:
        return [int(v) for v in f]
    return [int(np.min(c)) for c in np.array_split(f, n)]


def build_curves(cat, only=None):
    os.makedirs(CURVES, exist_ok=True)
    F = {k: i for i, k in enumerate(cat["fields"])}
    by_host = {}
    for r in cat["rows"]:
        by_host.setdefault(r[F["h"]], []).append(r)
    index = []
    jobs = []
    for host in FEATURED:
        if only and slug(host) not in only:
            continue
        if host not in by_host:
            log(f"  (featured host not in archive: {host})")
            continue
        jobs.append(("host", host))
    for fa in FALSE_ALARMS:
        if not only or fa["id"] in only:
            jobs.append(("fa", fa))

    def run(job):
        kind, x = job
        try:
            if kind == "host":
                planets = by_host[x]
                got = choose_and_fetch(x, planets, F, cat, PREFER.get(x))
                if not got:
                    return None
                mission, label, url, toff, buf = got
                c = process_curve({"id": slug(x), "name": x, "kind": "host"}, mission, label, url, toff, buf)
            else:
                info = resolve_sesame(x["q"])
                cands, files = [], []
                if info["kic"]:
                    files = kepler_files(info["kic"])
                    cands += [("Kepler", f"Quarter {q}", url, KEP_OFF) for (q, a, b), url in files]
                if info["tic"] and not cands:
                    for sec in sorted(cat["tess"]["sectors"], key=int):
                        url = tess_url(info["tic"], int(sec), cat["tess"]["sectors"])
                        try:
                            urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers=HDRS), timeout=30)
                            cands.append(("TESS", f"Sector {sec}", url, TESS_OFF))
                        except Exception:
                            pass
                if not cands:
                    log(f"  ! no light curve for {x['name']}")
                    return None
                # Boyajian's star: the quarter with the deepest dip; otherwise the longest early quarter / first sector
                if cands[0][0] == "Kepler":
                    spans = {f"Quarter {q}": b - a for (q, a, b), _u in files}
                    pick = max(cands[:6], key=lambda c: spans.get(c[1], 0))
                else:
                    pick = cands[0]
                best, bestmin = None, None
                if x["id"] == "boyajians-star":
                    for c in cands:
                        if c[1] in ("Quarter 16", "Quarter 17", "Quarter 8"):
                            buf = http(c[2])
                            t, f, *_ = lc_from_fits(buf, "Kepler")
                            if bestmin is None or np.nanmin(f) < bestmin:
                                best, bestmin = (c, buf), np.nanmin(f)
                if best:
                    (mission, label, url, toff), buf = best
                else:
                    mission, label, url, toff = pick
                    buf = http(url, timeout=300)
                meta = {"id": x["id"], "name": x["name"], "kind": "fa", "fa": x["kind"], "label": x["label"],
                        "blurb": x["blurb"], "aka": x["aka"], "star": info}
                c = process_curve(meta, mission, label, url, toff, buf)
            with open(os.path.join(CURVES, c["id"] + ".json"), "w") as f:
                json.dump(c, f, separators=(",", ":"))
            log(f"  ok {c['name']:<18} {c['mission']} {c['seg']:<12} {c['n']} pts")
            return {"id": c["id"], "name": c["name"], "kind": c["kind"], "mission": c["mission"], "seg": c["seg"],
                    "spark": sparkline(c), **({"label": c["label"], "fa": c["fa"], "blurb": c["blurb"],
                                               "aka": c["aka"], "star": c["star"]} if c["kind"] == "fa" else {})}
        except Exception as e:
            log(f"  ! {x if isinstance(x, str) else x['name']}: {e}")
            return None

    with cf.ThreadPoolExecutor(6) as ex:
        for r in ex.map(run, jobs):
            if r:
                index.append(r)
    ipath = os.path.join(CURVES, "index.json")
    if only and os.path.exists(ipath):
        with open(ipath) as f:
            old = json.load(f)["curves"]
        new_ids = {c["id"] for c in index}
        index = [c for c in old if c["id"] not in new_ids] + index
    keep = {slug(h) for h in FEATURED} | {fa["id"] for fa in FALSE_ALARMS}
    index = [c for c in index if c["id"] in keep]
    for fn in os.listdir(CURVES):
        if fn.endswith(".json") and fn != "index.json" and fn[:-5] not in {c["id"] for c in index}:
            os.remove(os.path.join(CURVES, fn))
    with open(ipath, "w") as f:
        json.dump({"generated": cat["generated"], "curves": index}, f, separators=(",", ":"))
    log(f"wrote {len(index)} curves")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--catalog", action="store_true")
    ap.add_argument("--curves", action="store_true")
    ap.add_argument("--only", help="comma-separated curve ids to rebuild (e.g. algol,hd-209458)")
    a = ap.parse_args()
    do_cat = a.catalog or not a.curves
    do_cur = a.curves or not a.catalog
    if do_cat:
        cat = build_catalog()
    else:
        with open(os.path.join(DATA, "catalog.json")) as f:
            cat = json.load(f)
    if do_cur:
        build_curves(cat, set(a.only.split(",")) if a.only else None)


if __name__ == "__main__":
    main()
