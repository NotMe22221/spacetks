# ExoHunter

Hunt for exoplanets in real NASA starlight. Every dot on the chart is a real brightness measurement from NASA's TESS, Kepler or K2 space telescopes. ExoHunter finds the dips, and you decide whether each one is a planet or a false alarm.

**Live:** https://notme22221.github.io/spacetks/ (once GitHub Pages is switched on; see *Deploy* below)

## What it does

- **Every confirmed exoplanet.** 6,477 planets around 4,868 stars from the [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/), with discovery year, method, facility, distance, size, temperature and orbit for each.
- **Real light curves, live.** It downloads the official TESS / Kepler / K2 FITS file straight from NASA's [MAST](https://archive.stsci.edu/) archive and reads it in the browser. 4,251 planet hosts have TESS 2-minute data, and Kepler and K2 stars are covered too.
- **Search any star.** Look up any planet or host by name, nickname or catalogue alias ("Proxima b", "51 Pegasi b", "Kepler-90", "Tau Ceti"); typos get a *Did you mean…?* Searching for a planet opens its star and jumps to that planet's transit. Any other star (Polaris, Betelgeuse, "TIC 25155310", "KIC 8462852"…) is resolved through CDS Sesame / SIMBAD, and ExoHunter then asks MAST which TESS sectors observed it.
- **Sensitivity slider and threshold line.** The detection threshold is in sigmas (15σ strict → 3σ sensitive). Set it with the slider, or drag the line across the dip-strength strip under the chart: every peak that pokes above the line is flagged, instantly. The default, 7.2σ, is close to the 7.1σ cutoff NASA's Kepler pipeline used. Live readouts count known transits, unexplained dips and false alarms. When nothing reaches the threshold, one tap lowers it to 4σ (with a smooth sweep) or stacks every transit of the best planet.
- **Click any dip** to see the verdict (with a planet-likeness score out of 100, right beside the chart; on phones a bar under the chart jumps to it) and the evidence: NASA's predicted transit times and expected depth, timing drift, blocker size, U vs V shape, odd/even depths, secondary eclipse, duration vs. star density, centroid shift, data gaps, stellar variability. Planets that circle two stars (Kepler-16, -34, -35, -38, -47, TOI-1338…) are told apart from the stars' own eclipses. Each dip comes with a to-scale animation.
- **False-alarm gallery.** Algol and Beta Lyrae (eclipsing binaries), RR Lyrae (a pulsating star, opened in the Raw view so you see it breathe), Boyajian's Star (irregular dust dimming) and two Kepler eclipsing binaries.
- **Fold and period search.** Stack every orbit of a known planet, or run a Box Least Squares search to find the period yourself. When a published timetable has drifted (a tiny period error adds up over hundreds of orbits, as with TRAPPIST-1), ExoHunter re-centres the stack and says so.
- **Listen to the starlight.** Press *Listen* and the visible light curve plays as sound: pitch follows brightness, so every dip is a drop in pitch, and flagged dips chime (bright for a planet, low for a false alarm) while a playhead sweeps the chart.
- **Planet or not?** A five-round game built from the saved NASA light curves, with the star's name hidden: decide whether a planet, two eclipsing stars or the star itself made the dips, then see the answer, the clue that gives it away, and open the star. Start it from the intro, the false-alarm gallery or `#play`; it works offline and with keys 1–3.
- **Share a dip.** *Share* copies a link such as `exohunter.html#kepler-16@2455655.4625` that opens the same star with that dip selected and zoomed, lowering the threshold if the dip needs it.
- **Next transit countdown.** For transiting planets with a good timetable, the dossier counts down to the next time the planet crosses its star, with the uncertainty.
- **Two-star systems.** For circumbinary planets like Kepler-16 b, the orbit map and the transit animation show both suns, and a period search that lands on the stars' own eclipse cycle says so.
- **Habitable zone and fun facts.** Each star's habitable zone (Kopparapu et al. 2013) is drawn on the orbit map, and the facts say which planets sit in it, how long their light took to reach us, how hot they are, and whether JWST has been booked to watch them.
- **Explore.** A sky map of every host star, discoveries by year, and the newest planets added to NASA's archive.

## How the live data works

| Data | Source | How it reaches the browser |
|---|---|---|
| Planet catalog | NASA Exoplanet Archive TAP API (`pscomppars`, `ps`, `keplernames`, `k2pandc`) + MAST sector lists | The archive's API sends no CORS headers, so browsers can't call it from another site. A GitHub Action (`.github/workflows/refresh-nasa-data.yml`) queries it **every night** and commits `data/catalog.json`. |
| Light curves | MAST public S3 bucket (`stpubdata`): TESS SPOC 2-min, Kepler and K2 long-cadence PDCSAP flux | Streamed **live** in the browser (the bucket allows cross-origin reads), then parsed by a small FITS reader in `exohunter.js`. |
| Star names | CDS Sesame (SIMBAD) | Called live from the browser. |
| Saved copies | `data/curves/*.json`: 143 featured stars and false alarms | Shown instantly while the live file downloads, and used when MAST can't be reached (offline demos, school networks). |

The header chip shows whether the live link to MAST is up. Each light curve is labelled **LIVE from NASA MAST** or **Saved NASA copy**.

## Deploy on GitHub Pages

1. Put the files in the repo root, keeping these names: `exohunter.html`, `exohunter.js`, `index.html`, `data/`, `scripts/`, `.github/workflows/`.
2. Settings → Pages → Deploy from branch → `main` / root.
3. Settings → Actions → General → Workflow permissions → **Read and write** (so the nightly refresh can commit).
4. Optional: Actions → *Refresh NASA data* → **Run workflow** to refresh straight away.

Links like `https://notme22221.github.io/spacetks/#trappist-1`, `exohunter.html#trappist-1`, `#algol`, `#kepler-22` or `#tic-25155310` open a star directly, and `index.html` forwards to the app.

## Run locally

```sh
python3 -m http.server 8000      # then open http://localhost:8000/exohunter.html
```

It must be served over HTTP: opening the file directly can't load `data/`.

## Refresh the data yourself

```sh
pip install numpy
python3 scripts/build_data.py --catalog                    # planet catalog (~1 min)
python3 scripts/build_data.py --curves                     # all saved light curves (~10 min)
python3 scripts/build_data.py --curves --only algol,kepler-22
```

## Honest limits

- ExoHunter's vetting is a teaching tool. Real confirmation needs follow-up such as spectroscopy and high-resolution imaging.
- Very bright stars (Vega, Sirius) often have no standard 2-minute TESS light curve, and many planets never transit from our viewpoint. ExoHunter tells you when that's the case.
- Small planets and faint stars (TRAPPIST-1, Kepler-186, WD 1856+534) give transits too weak to see one at a time; stack them in the fold panel.

## Credits

This research uses the NASA Exoplanet Archive, operated by Caltech under contract with NASA, and data from the Mikulski Archive for Space Telescopes (MAST) at STScI. TESS and Kepler/K2 light curves come from the SPOC and Kepler pipelines. Star names are resolved with CDS Sesame / SIMBAD (Strasbourg).
