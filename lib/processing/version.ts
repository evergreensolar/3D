// Bump when processing output changes (report pictures, shading, generation…). Versions processed
// by an older pipeline are re-processed automatically the next time the team opens the project.
// 5 = close-up report views on the panels, terrain handling, sunny-day curve.
// 7 = panel size with the frame; shade on each panel's bypass sections for the string-wise shading loss.
// 8 = PVsyst-style loss chain (energy model revision 4): each panel's sky-view shading and mounting-height Uc.
export const PIPELINE_VERSION = 8;
