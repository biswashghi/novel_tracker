import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/jadefishing/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".entry-content.wp-block-post-content", {});
