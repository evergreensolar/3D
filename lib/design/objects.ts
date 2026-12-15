// The Design Studio's object library: categories, and how a placed object is fitted to the design.
export const OBJECT_CATEGORIES = ["tree", "ladder", "stair", "walkway", "tank", "railing", "furniture", "vehicle", "person", "other"] as const;
export type ObjectCategory = (typeof OBJECT_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<ObjectCategory, string> = {
  tree: "🌳 Trees", ladder: "🪜 Ladders", stair: "Stairs", walkway: "Walkways", tank: "Tanks", railing: "Railings",
  furniture: "Furniture", vehicle: "Vehicles", person: "People", other: "Other",
};
/** A library object as the studio lists it. */
export interface LibraryObject { id: string; name: string; category: ObjectCategory; size: [number, number, number]; url: string; canEdit: boolean }
