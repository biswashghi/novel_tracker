import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/freewebnovel/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "#article, #chapter-content, .chapter-content", {});
