// Trees and plants common around West Bengal, with a typical grown-up size, so placing one needs no measuring.
// Heights and crown spreads are typical mature sizes (m); change them on the tree if the real one differs.

/** How the tree is drawn. */
export type TreeForm = "broad" | "umbrella" | "column" | "palm" | "fan-palm" | "banana" | "bamboo" | "pot";

export interface TreeSpecies {
  key: string;
  name: string;
  bn: string;
  h: number;
  /** Crown spread (diameter). */
  w: number;
  form: TreeForm;
  /** Leaf colours (and flowers, for a flowering tree). */
  greens?: string[];
  flowers?: string;
  /** Stands on the roof (pots) rather than the ground. */
  onRoof?: boolean;
}

const DARK = ["#24561f", "#2f6b2a", "#336b2b", "#3b7d31", "#2a5a25"];
const MID = ["#3b7d31", "#4a8a3a", "#5c9a45", "#467f36", "#2f6b2a"];
const LIGHT = ["#5c9a45", "#6aa84f", "#7cb35a", "#4a8a3a", "#88bd62"];

export const TREE_SPECIES: TreeSpecies[] = [
  { key: "coconut", name: "Coconut", bn: "নারকেল", h: 15, w: 7, form: "palm", greens: ["#4d7f2a", "#5b8f32", "#6a9a3a"] },
  { key: "tal", name: "Palmyra palm", bn: "তাল", h: 18, w: 6, form: "fan-palm", greens: ["#3f6f2a", "#4b7c31", "#577f36"] },
  { key: "supari", name: "Betel nut palm", bn: "সুপারি", h: 13, w: 3.5, form: "palm", greens: ["#4d8a2a", "#5b9832"] },
  { key: "khejur", name: "Date palm", bn: "খেজুর", h: 9, w: 5, form: "palm", greens: ["#55753a", "#647f44", "#4a6a33"] },
  { key: "bot", name: "Banyan", bn: "বট", h: 18, w: 22, form: "broad", greens: DARK },
  { key: "ashwattha", name: "Peepal", bn: "অশ্বত্থ", h: 16, w: 14, form: "broad", greens: MID },
  { key: "aam", name: "Mango", bn: "আম", h: 12, w: 10, form: "broad", greens: DARK },
  { key: "kanthal", name: "Jackfruit", bn: "কাঁঠাল", h: 12, w: 9, form: "broad", greens: DARK },
  { key: "neem", name: "Neem", bn: "নিম", h: 12, w: 9, form: "broad", greens: MID },
  { key: "jam", name: "Black plum (Jamun)", bn: "জাম", h: 14, w: 9, form: "broad", greens: DARK },
  { key: "krishnachura", name: "Gulmohar", bn: "কৃষ্ণচূড়া", h: 10, w: 11, form: "umbrella", greens: LIGHT, flowers: "#e2401c" },
  { key: "radhachura", name: "Yellow flame tree", bn: "রাধাচূড়া", h: 9, w: 8, form: "umbrella", greens: LIGHT, flowers: "#f2c12e" },
  { key: "shimul", name: "Silk cotton", bn: "শিমুল", h: 20, w: 10, form: "umbrella", greens: MID, flowers: "#c8281e" },
  { key: "debdaru", name: "Mast tree", bn: "দেবদারু", h: 12, w: 3, form: "column", greens: DARK },
  { key: "eucalyptus", name: "Eucalyptus", bn: "ইউক্যালিপটাস", h: 20, w: 5, form: "column", greens: ["#6f8f5a", "#7d9a66", "#62824f"] },
  { key: "peyara", name: "Guava", bn: "পেয়ারা", h: 5, w: 4, form: "broad", greens: LIGHT },
  { key: "lebu", name: "Lemon", bn: "লেবু", h: 3, w: 2.5, form: "broad", greens: MID },
  { key: "sajne", name: "Drumstick", bn: "সজনে", h: 8, w: 5, form: "umbrella", greens: LIGHT },
  { key: "pepe", name: "Papaya", bn: "পেঁপে", h: 5, w: 2.5, form: "palm", greens: ["#5c9a45", "#6aa84f"] },
  { key: "kola", name: "Banana", bn: "কলা", h: 4, w: 3, form: "banana", greens: ["#5f9e3a", "#6fae44", "#7cb84c"] },
  { key: "bansh", name: "Bamboo clump", bn: "বাঁশঝাড়", h: 12, w: 5, form: "bamboo", greens: ["#6a9a3a", "#7aa845", "#5c8c33"] },
  { key: "tob", name: "Flower pot", bn: "ফুলের টব", h: 0.7, w: 0.5, form: "pot", greens: MID, flowers: "#e0457b", onRoof: true },
  { key: "tulsi", name: "Tulsi mancha", bn: "তুলসী মঞ্চ", h: 1.2, w: 0.7, form: "pot", greens: DARK, onRoof: true },
  { key: "bagan-bilash", name: "Bougainvillea (big pot)", bn: "বাগানবিলাস টব", h: 1.8, w: 1.2, form: "pot", greens: MID, flowers: "#d6338f", onRoof: true },
];

export const speciesOf = (key?: string | null) => TREE_SPECIES.find((s) => s.key === key) ?? null;
