import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/fenrirealm/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".reader-area", {});
