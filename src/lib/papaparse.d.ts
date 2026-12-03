// Minimal type declarations for the subset of papaparse used server-side
// (src/lib/gift-codes.ts). The package ships without types and
// @types/papaparse is not installed. Remove this file if @types/papaparse
// is added to devDependencies.
declare module "papaparse" {
  export interface ParseError {
    type: string;
    code: string;
    message: string;
    row?: number;
    index?: number;
  }

  export interface ParseMeta {
    delimiter: string;
    linebreak: string;
    aborted: boolean;
    truncated: boolean;
    cursor: number;
    fields?: string[];
  }

  export interface ParseResult<T> {
    data: T[];
    errors: ParseError[];
    meta: ParseMeta;
  }

  export interface ParseConfig {
    delimiter?: string;
    newline?: string;
    quoteChar?: string;
    escapeChar?: string;
    header?: boolean;
    skipEmptyLines?: boolean | "greedy";
    delimitersToGuess?: string[];
    preview?: number;
  }

  export function parse<T = string[]>(input: string, config?: ParseConfig): ParseResult<T>;

  const Papa: {
    parse: typeof parse;
  };
  export default Papa;
}
