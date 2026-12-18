import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/wtrlab/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".chapter-tracker.active", {});
