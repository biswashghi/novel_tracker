import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/peachesatdusk/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "main .entry-content", {});
