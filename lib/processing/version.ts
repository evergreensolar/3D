// Bump when processing output changes (report pictures, shading, generation…). Versions processed
// by an older pipeline are re-processed automatically the next time the team opens the project.
// 5 = close-up report views on the panels, terrain handling, sunny-day curve.
// 7 = panel size with the frame; shade on each panel's bypass sections for the string-wise shading loss.
// 8 = PVsyst-style loss chain (energy model revision 4): each panel's sky-view shading and mounting-height Uc.
export const PIPELINE_VERSION = 8;

// Bump when only the PDF's layout changes. A stored PDF made by an older layout is rebuilt from the saved version
// (as saving the electrical design does) the next time it is opened, downloaded or sent: only the project's newest
// processed version, and never a customer-approved (locked) one, whose PDF stays as approved. The revision is kept
// next to the PDF as "<report key>.rev" (lib/processing/server.ts freshReport).
// 2 = cover page fits on page 1 (no near-blank pages), tiles / tables / SLD text no longer overlap.
export const REPORT_REV = 2;
