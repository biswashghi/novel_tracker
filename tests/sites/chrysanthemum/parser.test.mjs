import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/chrysanthemum/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".reader-chapter-text", {});
