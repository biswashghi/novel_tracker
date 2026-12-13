import { defineSite } from "../defaults.js";
import { pathId } from "../helpers.js";

const identity = {
  work: pathId(/^\/book\/[^/]+_(\d+)(?:\/|$)/),
  chapter: pathId(/^\/book\/[^/]+\/(?:[^/]+_)?(\d+)\/?$/)
};

export default defineSite({
  id: "webnovel",
  name: "Webnovel",
  hosts: ["webnovel.com"],
  identity,
  policy: { reason: "Public catalog access challenged. The reader loads chapters dynamically." }
});
