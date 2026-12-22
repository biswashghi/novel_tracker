import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/botitranslation/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, ".chapter-content, #chapter-content, .reading-content",  { 'a[href^="/book/"]': { href: fixture.home, textContent: "Test Book" } });
