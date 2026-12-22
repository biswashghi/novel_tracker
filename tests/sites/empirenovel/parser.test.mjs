import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/empirenovel/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "#chapter-content, .chapter-content, #chapterContent, .reading-content, article .prose", {});
