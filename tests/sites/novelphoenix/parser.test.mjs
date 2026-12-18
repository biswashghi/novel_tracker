import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/novelphoenix/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "#chapter-container #content", {});
