import { checkSerial } from "../check-serial.js";
import site from "../../../src/sites/fringecapybara/site.js";
import fixture from "./reader.js";

checkSerial(site, fixture, "article .sqs-layout", {});
