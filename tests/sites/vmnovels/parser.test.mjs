import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/vmnovels/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "article.type-post .entry-content", {});
