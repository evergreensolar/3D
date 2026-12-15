import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLatLng } from "@/components/studio/ImageryPicker";

test("lat/long typed or pasted from Google Maps", () => {
  assert.deepEqual(parseLatLng("22.5726, 88.3639"), { lat: 22.5726, lng: 88.3639 });
  assert.deepEqual(parseLatLng("22.5726 88.3639"), { lat: 22.5726, lng: 88.3639 });
  assert.deepEqual(parseLatLng("https://www.google.com/maps/place/x/@22.572611,88.363911,19z"), { lat: 22.572611, lng: 88.363911 });
  assert.deepEqual(parseLatLng("https://www.google.com/maps?q=22.57,88.36"), { lat: 22.57, lng: 88.36 });
  assert.deepEqual(parseLatLng("https://www.google.com/maps/place/x/data=!3d22.5701!4d88.3602"), { lat: 22.5701, lng: 88.3602 });
  assert.equal(parseLatLng("95, 88"), null);
  assert.equal(parseLatLng("Kolkata"), null);
});
