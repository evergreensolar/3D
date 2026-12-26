# PVsyst files ↔ datasheet: what each key is and how the portal uses it

The portal reads `.OND` (inverter) and `.PAN` (module) files in `lib/engineering/pvsyst.ts`. This page lists
each key next to the datasheet row it matches, so a file can be checked against the datasheet.

Worked example: PVBLINK PVBSM3.3K-M1. The OND file is compared with the "2 – 4 KW Mini Single Phase" datasheet.

## Inverter (.OND)

| OND key | Datasheet row | PVBSM3.3K-M1: file / datasheet | Used for |
|---|---|---|---|
| `Manufacturer`, `Model` | Model | PVBLINK PVBSM3.3K-M1 | name; picks datasheet values kept in `lib/engineering/datasheets.ts` |
| `PNomConv` | Rated output power | 3.3 kW / 3.3 kW | AC size, DC/AC ratio |
| `PMaxOUT` | Max. active power | 3.3 / 3.3 kW | output by temperature |
| `MonoTri` | (single / three phase) | Mono / single | phase, **checked against the AC current** |
| `VOutConv` | Rated grid voltage | 230 V / 230 V | AC current, AC cable drop |
| `INomAC` | Rated grid output current | 14.3 / 14.3 A | phase check (I = P ÷ 230 single, P ÷ (1.732 × 400) three) |
| `IMaxAC` | Max. output current | 14.3 / 14.3 A | AC MCB (next size above 1.25 × this), AC cable |
| `VAbsMax` | Max. input voltage | 600 / 600 V | most modules in series (cold Voc) |
| `VMppMin` – `VMPPMax` | MPPT voltage range | 80–580 / 80–580 V | fewest / most modules in series (hot Vmp) |
| `VStart` / `VSeuil` | Start-up voltage | **not in file** / 40 V | fewest modules in series |
| `VmppNom` | (nominal DC voltage) | 360 V / — | shown only |
| `NbMPPT`, `NbInputs` | MPPT number, String number per MPPT | 1, 1 / 1, 1 | stringing |
| `IMaxDC` | Max. input current per MPPT | 18 / 18 A | current check (clips a little above it) |
| `IscMax` (rare) | Max. short circuit current per MPPT | **not in file** / 22 A | current check (**fails** above it) |
| `PMaxDC` | Recommended max. PV power | **3.3** / **4.95 kW** | most PV allowed. If the file only repeats the AC rating, the portal uses the datasheet value or 1.4 × AC |
| `PNomDC` | (DC input rating) | 3.3 kW / — | shown only |
| `EfficMax` | Max. overall efficiency | 98.6 / 98.5 % | shown |
| `EfficEuro` | Max. EU efficiency | 98.1 / 98.1 % | yearly conversion loss |
| `ProfilPIO` points | (efficiency curve) | 8 points / — | efficiency at each load, Euro figure if missing |
| `PSeuil` | (power to start feeding) | 16.3 W / — | shown |
| `TanPhiMin/Max` | Power factor | **not in file** / 0.8 lead – 0.8 lag | shown |
| `TPMax`, `TPNom`, `TPLim1`, `PLim1`, `TPLimAbs` | Operating ambient temperature | 25 / 50 / 60 °C / −25 – 60 °C | heat-derating check |
| `Night_Loss` | (night consumption) | — | shown |
| `Transfo` | Topology | Without / Transformerless | shown |
| `Width`, `Height`, `Depth`, `Weight` | Dimension, Weight | 320 × 220 × 155 mm, 6.5 kg / 320 × 220 × 132–155 mm, 5.2–5.5 kg | shown |

Not used in calculations (datasheet only): THDi, protections, IP rating, altitude, standards, display and communications.

### Known file mistakes the portal handles
- **Wrong phase** (Deye SUN-5K-G04 says "Tri" at 21.7 A): the AC current decides; a note goes with it.
- **Per-MPPT current written as the total** (Deye G04 `IMaxDC=19.5` on 2 MPPTs). When dividing gives
  less than 12.5 A per MPPT, the figure is read as the per-MPPT Isc limit; usable input is taken as Isc ÷ 1.5.
- **`PMaxDC` equal to the AC rating** (PVBLINK 3.3K): this is not the PV limit. The portal uses the
  datasheet value or 1.4 × AC.
- **Missing start voltage / Isc / power factor:** the portal guesses from the file, marks the value as
  guessed, and uses datasheet values when it has them.

## Module (.PAN)

| PAN key | Datasheet row | Used for |
|---|---|---|
| `Manufacturer`, `Model`, `PNom` | Model, Pmax (STC) | name, kWp |
| `PNomTolLow/Up` | Power tolerance | module quality loss |
| `Voc`, `Isc`, `Vmp`, `Imp` | Electrical data at STC | stringing, current checks |
| `muVocSpec` | Temperature coefficient of Voc | cold Voc (worked out from the diode model if missing) |
| `muISC` | Temperature coefficient of Isc | hot current |
| `muPmpReq` | Temperature coefficient of Pmax | temperature loss |
| `NCelS`, `NCelP`, `NDiode`, `SubModuleLayout` | Cell number, bypass diodes | diode model (Vmp hot, low light) |
| `CellWidth/Height` | Cell type (182 / 210 mm) | shown |
| `Technol`, remarks (`Str_…`) | Cell type (PERC / TOPCon / HJT) | shown in the equipment list and PDF |
| `BifacialityFactor` | Bifaciality | rear-side gain |
| `VMaxIEC`, `VMaxUL` | Max. system voltage | most modules in series |
| `IMaxDiode` | (bypass diode current) | shown |
| `RSerie`, `RShunt`, `Rp_0`, `Rp_Exp`, `Gamma`, `muGamma` | — (PVsyst one-diode model) | Vmp hot, low-light behaviour |
| `RelEffic200…800` | Low-irradiance performance | low-light loss |
| `IAMProfile` | — (glass angle loss) | reflection loss |
| `OperPoints` (True,G,T,…) | — (test-house measurements) | "measured by the test house" table |
| `Height`, `Width`, `Depth`, `Weight` | Dimensions, Weight | layout, roof load, structure |

**Datasheet only (not in PAN):** max series fuse rating, NMOT/NOCT, mechanical load, frame, glass,
connector, cable length, warranty. The fuse rating is used for string fuses. It is typed by hand
(Library → Modules → Edit).

### Gaps in the two PAN files received
- Waaree BiN-21-620 (TÜV): `muVocSpec` and `Weight` are missing. Its datasheet has not been added yet.
- Premier PE-132-620THGB-G12R (URS) compared with the "PE-132 TOPCon G12R 600–630 W" datasheet.

## Rule: the file's values are used; the datasheet checks them and fills gaps

The PAN / OND file is the source. For models whose datasheet the team supplied
(`lib/engineering/datasheets.ts`: Premier PE-132 G12R 600–630 W, Vikram HYPERSOL 615–640 W, PVBLINK 2–4 kW Mini):
- Every value read from the file stays. The import records these in `fromFile`.
- The file is checked against the datasheet. A value matches when it is within the datasheet's tolerance:
  ±3 % for STC values, currents, weight and PV power; ±0.01 %/°C for coefficients; exact for voltages and counts.
  The Library shows "Matches datasheet" or "N differ from datasheet" (hover for the list), and the PDF
  prints the comparison table.
- Only what the file does not hold, or only guesses, comes from the datasheet: NOCT, fuse rating,
  degradation, warranties, mechanical load, start voltage, inverter Isc limit, power factor, and the cell
  type when the file only says "mono".

| Premier 620 W | PAN file (used) | Datasheet | |
|---|---|---|---|
| Voc / Isc | 49.50 V / 15.62 A | 48.98 V / 16.10 A | +1.1 % / −3.0 %: match (±3 %) |
| Vmp / Imp | 40.60 V / 15.20 A | 40.60 V / 15.28 A | match |
| Coefficients Pmax / Voc / Isc | −0.282 / −0.252 / 0.039 %/°C | −0.29 / −0.25 / 0.045 | match |
| Weight | 34 kg | 33.5 kg ±3 % | match |
| Tolerance + | 2 % | 3 % | **differs** |
| Frame depth | 30 mm | 35 mm | **differs** |
| Filled from the datasheet | — | NOCT 45 °C, fuse 30 A, TOPCon, degradation 1 % then 0.4 %/yr, 30/12-year warranty, 2400/5400 Pa | |

Vikram HYPERSOL VSMDH.66.630.05 (DEKRA PAN): every value the PAN shares with the datasheet matches (Voc 49.5 V, Isc 16.05 A,
Vmp 41.6 V, Imp 15.15 A are identical). Filled from the datasheet: NOCT 45 °C, fuse 30 A, N-type, degradation 1 % then 0.4 %/yr,
30/12-year warranty, 2400/5400 Pa. The portal adds this panel to every Library once ("vikram-630-seeded"), marked DCR
(neither file says so; Evergreen confirmed it) and not offered on the quote page until an admin saves its price.

PVBLINK PVBSM3.3K-M1: all 12 values in the OND match. Filled from the datasheet: start 40 V, Isc 22 A,
max PV power 4.95 kWp (the file's PMaxDC 3.3 kW is only the DC rating), power factor 0.8.

## Hybrid inverters and batteries (not in PVsyst files)

`.OND` files have no battery block and PVsyst battery files are not imported, so these values are typed in from the
maker's datasheet in Library → Inverters (choose the type "Hybrid" or "Solar PCU") and Library → Batteries. A battery
`.json` file (one spec or a list, the same fields as the form) can also be imported on the Batteries tab.

| Where | Datasheet row | Field |
|---|---|---|
| Hybrid inverter | Battery type / voltage range | `battery.chems`, `battery.bus` (LV 48 V class or HV stack), `battery.vMin` – `battery.vMax` |
| Hybrid inverter | Max charge / discharge current, power | `battery.maxChargeA`, `battery.maxDischargeA`, `battery.maxChargeKw`, `battery.maxDischargeKw` |
| Hybrid inverter | BMS communication | `battery.bmsComm` (CAN, RS485) |
| Hybrid inverter | Backup (EPS / UPS) output, peak, switch time | `backup.kw`, `backup.peakKva`, `backup.peakS`, `backup.switchMs`, `backup.port` |
| Battery | Nominal voltage, capacity, energy | `nomV`, `ah` (lead-acid at C10), `kwh` (= V × Ah ÷ 1000, checked) |
| Battery | Voltage range, DoD, charge / discharge current | `vMin`, `vMax`, `dodPct`, `maxChargeA`, `maxDischargeA` |
| Battery | Round-trip efficiency, cycle life, calendar life, warranty | `rtePct`, `cycles` at `cyclesAtDodPct`, `calendarYears` at `calendarRefC`, `warrantyYears`, `eolPct` |
| Battery | Modules in series / parallel, BMS, temperature | `seriesMax`, `parallelMax`, `bms`, `bmsComm`, `tempMinC` – `tempMaxC` |

The portal adds generic hybrid inverters and batteries once (make "Generic", marked "Enter the datasheet before
quoting"); they are class values, not any maker's figures.
