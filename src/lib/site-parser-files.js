import { siteParserFiles } from "../sites/index.js";

// The scripts that make up the page parser, in load order: the shared core,
// one parser per site, then the extractor that picks a parser. The popup and
// the save shortcut inject these; the build puts the same list in the
// manifest's content scripts. Both come from src/sites/index.js.
export const PARSER_FILES = Object.freeze(siteParserFiles());
