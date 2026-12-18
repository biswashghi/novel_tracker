import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/vanishintofiction/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".reading-content", {});
