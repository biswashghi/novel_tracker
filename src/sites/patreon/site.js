import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: () => "",
  chapter: pathId(/\/posts\/(?:[^/]*-)?(\d+)\/?$/)
};

export default defineSite({
  id: "patreon",
  name: "Patreon",
  hosts: ["patreon.com"],
  identity,
  policy: { reason: "Creator posts can span multiple works and membership tiers." }
});
