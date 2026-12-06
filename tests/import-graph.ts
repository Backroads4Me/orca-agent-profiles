// Module specifiers a source file imports, for the tests that walk the import graph.
//
// Every form a module can load another with is read: `import ... from`, `export ...
// from`, a bare side-effect `import`, and a dynamic `import(...)`, each with a double,
// single or backtick quote. A walk that missed one of them would let a file reach a
// module without the test seeing it.

/** Every static or dynamic module specifier in `source`, in source order. */
export function importSpecifiers(source: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'\u0060])([^"'\u0060\n]+)\1/g;
  return [...source.matchAll(pattern)].map((match) => match[2]!);
}

/** The relative specifiers only: the files of this repository a module loads. */
export function relativeImports(source: string): string[] {
  return importSpecifiers(source).filter((specifier) => /^\.{1,2}\//.test(specifier));
}
