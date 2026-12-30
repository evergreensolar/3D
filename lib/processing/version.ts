// Bump when processing output changes (report pictures, shading, generation…). Versions processed
// by an older pipeline are re-processed automatically the next time the team opens the project.
// 5 = close-up report views on the panels, terrain handling, sunny-day curve.
// 7 = panel size with the frame; shade on each panel's bypass sections for the string-wise shading loss.
// 8 = PVsyst-style loss chain (energy model revision 4): each panel's sky-view shading and mounting-height Uc.
// 9 = shade followed over every cell of the panels and its electrical effect on the strings (lib/energy/shadeloss.ts).
//     Versions of 8 get that effect on their stored figures without processing (lib/processing/shade-heal.ts); they are
//     processed again only when shade costs them 1 % or more.
export const PIPELINE_VERSION = 9;

// Bump when only the PDF's layout changes. A stored PDF made by an older layout is rebuilt from the saved version
// (as saving the electrical design does) the next time it is opened, downloaded or sent: only the project's newest
// processed version, and never a customer-approved (locked) one, whose PDF stays as approved. The revision is kept
// next to the PDF as "<report key>.rev" (lib/processing/server.ts freshReport).
// 2 = cover page fits on page 1 (no near-blank pages), tiles / tables / SLD text no longer overlap.
// 3 = one system size: with a saved electrical design, its module Wp × the panels (lib/engineering/size.ts); panels
//     left out of the strings are a note under the size. The .rev file also keeps the size the PDF was made with.
// 4 = shade as power lost (with its electrical effect on the strings), hours with shade, worst month.
// 5 = savings of designs with a battery count only the units used on site or sent to the grid, with the use of each month.
//     Also breakers, isolators and cables above the home sizes, a common breaker for several inverters, unequal strings written
//     out, lead-acid backup hours at the real discharge rate (lib/engineering/ratings.ts RATING_RULES).
// 6 = the panels' mounting measured to the roof sheet itself (flush panels show no structure height and get no rear gain);
//     each direction of the panels with its own tilt and count.
//     Also P75, P95 and P99 next to P50 and P90, each with its performance ratio; one rounding of each figure on every page;
//     the rear-side light of bifacial panels in its own row; clearer cable and string voltage notes and drawings
//     (lib/engineering/ratings.ts RATING_RULES 3).
// 7 = one loss list everywhere: the generation page, the electrical pages and the online design show the same lines and the
//     same total (lib/energy/loss-summary.ts); one heat-loss figure.
export const REPORT_REV = 7;
/** The first REPORT_REV with those savings: a version approved with an older PDF keeps the savings it was approved with. */
export const SAVINGS_REV = 5;
/** The first REPORT_REV with P75, P95 and P99 and their performance ratio. */
export const PXX_REV = 6;
