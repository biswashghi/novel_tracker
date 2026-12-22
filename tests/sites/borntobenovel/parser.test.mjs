import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/borntobenovel/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "#chapterContent", {});
