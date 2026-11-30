/**
 * R `pkg::name()` / `pkg:::name()` qualified calls.
 *
 * The scope query captures the whole `namespace_operator` as
 * `@reference.qualified-name`, so a call site carries `rawQualifiedName`
 * (`pkg::f`). Without it every tier discards the qualifier and guesses by
 * name: `dplyr::filter()` binds to an unrelated local `filter`, and
 * `mypkg::tidy()` inside a wrapper named `tidy` binds to the wrapper itself.
 *
 * {@link populateRQualifiedCalls} runs at `populateWorkspaceReferences` time
 * (before `finalizeScopeModel`, on cold and warm-cache runs alike, with the
 * workspace's `RPackageConfig`) and decides each qualified site by the
 * {@link rQualifierLocality} of its package:
 *
 *  - `external` (not local, and package discovery completed): the site is
 *    dropped from `referenceSites`, so no tier can guess an edge for it;
 *  - `local` with exactly one top-level definition of the name in the
 *    package's `R/` files: that definition is recorded per call site and
 *    returned by {@link resolveRQualifiedFreeCall}, which the free-call
 *    fallback consults before the lexical tiers (a precise 0.85 edge), when
 *    the operator is `:::`, or `::` and the name is public (the package has no
 *    NAMESPACE, or exports the name) or the caller is inside the package's
 *    directory tree ({@link rEnclosingPackageDir}). A `::` site naming a
 *    private or not-provably-exported name from outside is dropped (R errors
 *    there). The fallback resolves the hook before it applies a lexical name claim, so a
 *    caller's parameter, `for` variable or local assignment of the same name does not
 *    suppress the edge: `::` never consults local bindings;
 *  - `local` with two or more such definitions (same file or across files):
 *    the site is dropped (every valid target is inside the named package, so
 *    any edge would be provably wrong);
 *  - `local` with no definition: a re-export is the one case that resolves. When
 *    the package's NAMESPACE exports the name and has `importFrom(origin, name)` for
 *    a local `origin` that defines the name exactly once, the site is recorded against
 *    that definition. An `origin` that defines no `name` is followed in turn when it
 *    exports and re-exports the name itself, through at most `MAX_REEXPORT_HOPS` hops and
 *    never through a package already visited. Anything else drops the site: a name not
 *    exported, no `importFrom`, an external or multiply-defining origin, a cycle, a chain
 *    that ends in an external package or a package without the name, or `:::`;
 *  - `unknown` locality (discovery truncated, or no config): the package may belong to a
 *    package discovery never saw, so the site is kept WITHOUT a recorded target and meets only the
 *    name guess (0.5, `global-name-fallback`), never the 0.85 tier: a guess is less than proof, and
 *    nothing here proves the candidate is in the named package. It is dropped, vetoing the guess,
 *    in three cases: some top-level definition of the name sits under a registered package whose
 *    `DESCRIPTION` names a different package than `pkg` (that definition is provably not `pkg`'s;
 *    a definition outside every package, such as a loose script, is not vetoed); the caller's own
 *    scope chain already binds the bare name (the lexical tiers would bind that decoy ahead of the
 *    guess, as a wrong edge); or the qualifier cannot be parsed. Every kept site is tallied.
 *
 * Every dropped site is counted by reason ({@link rQualifiedDropCounts}); the counter is R-owned
 * and no resolution outcome is recorded for a dropped site (a dropped site has no precise target
 * for a shared reason to describe). `GITNEXUS_DEBUG_R_QUALIFIED_DROPS=1` prints one summary line
 * per pass.
 *
 * Invariant: after this pass a qualified call site survives without a recorded precise target
 * only when its package locality is unknown and no name in the caller's scope chain claims the
 * bare tail. The free-call fallback never reads `rawQualifiedName` between its explicit-path hook
 * and the scope-chain walk, so any other kept site without a target would walk the lexical scope
 * on the bare tail and bind a caller-local decoy (`pkg::missing()` to the caller's own
 * `missing`).
 *
 * The per-package definition counts are also recorded for the
 * global-name-fallback veto (`isRGlobalNameFallbackPlausible`).
 *
 * Import direction: this file imports `namespace-imports.ts`, never the other
 * way round, so `parseRQualifier` and the definition-count registry live there
 * and are re-exported here.
 */

import type { ParsedFile, ReferenceSite, SymbolDefinition } from 'gitnexus-shared';
import { createLogger } from '../../../logger.js';
import { rBuildSymbolVisibilityMemo, type RPackageConfig } from './package-config.js';
import { rBareName } from './bare-name.js';
import {
  parseRQualifier,
  parseRQualifierOperator,
  rEnclosingPackageDir,
  rFileBelongsToDiscoveredPackage,
  rOwningPackageDir,
  rPackageDirForFile,
  rPackageSymbolVisibility,
  rRecordQualifiedDefinitionCounts,
  rReexportOrigin,
  rSymbolVisibility,
  TOP_LEVEL_BINDABLE_TYPES,
} from './namespace-imports.js';

export { parseRQualifier } from './namespace-imports.js';

/** R dots belong to identifiers. A workspace-wide qualified-name tie cannot establish a binding. */
function pruneAmbiguousDottedCalls(files: ParsedFile[]): void {
  const first = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const file of files) {
    for (const def of file.localDefs ?? []) {
      const name = def.qualifiedName;
      if (!name?.includes('.') || (def.type !== 'Function' && def.type !== 'Method')) continue;
      const previous = first.get(name);
      if (previous === undefined) first.set(name, def.nodeId);
      else if (previous !== def.nodeId) ambiguous.add(name);
    }
  }
  if (ambiguous.size === 0) return;
  for (const [i, file] of files.entries()) {
    const disputed = (site: ReferenceSite) =>
      site.kind === 'call' &&
      site.rawQualifiedName === undefined &&
      site.explicitReceiver === undefined &&
      ambiguous.has(site.name);
    if (!file.referenceSites.some(disputed)) continue;
    const scopes = new Map(file.scopes.map((scope) => [scope.id, scope]));
    const kept = file.referenceSites.filter((site) => {
      if (!disputed(site)) return true;
      for (let scope = scopes.get(site.inScope); scope; scope = scopes.get(scope.parent!)) {
        if (
          scope.bindings
            .get(site.name)
            ?.some((ref) => ref.origin === 'local' && ref.def.type === 'Function')
        )
          return true;
      }
      return false;
    });
    if (kept.length !== file.referenceSites.length)
      files[i] = Object.freeze({ ...file, referenceSites: Object.freeze(kept) });
  }
}

/** Longest re-export chain `pkg::name` follows; a longer one gets no edge, like a cycle. */
const MAX_REEXPORT_HOPS = 8;

/** Whether a qualifier's package is a package of the analysed repo. */
export type RQualifierLocality = 'local' | 'external' | 'unknown';

/**
 * True when `filePath` sits under a `<pkg>/R/` directory: a `/`-delimited path
 * segment equal to `pkg` immediately followed by `R/` (`pkg/R/a.R`,
 * `deep/x/pkg/R/a.R`; not `mypkg/R/a.R`, not `pkg/scripts/a.R`).
 *
 * The directory name stands in for the package name only for a file that no discovered
 * package owns (the fallback for a package whose `DESCRIPTION` discovery missed or that has
 * none). A file under a discovered package's `R/` belongs to the package its `DESCRIPTION`
 * names, whatever its directory is called, so it is never evidence for another name.
 */
function isUnderPackageRDir(
  pkg: string,
  filePath: string,
  cfg: RPackageConfig | null | undefined,
): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  if (!normalized.startsWith(`${pkg}/R/`) && !normalized.includes(`/${pkg}/R/`)) return false;
  return !rFileBelongsToDiscoveredPackage(normalized, cfg);
}

/**
 * The directory names `<name>` of the `.../<name>/R/<file>` paths in `filePaths` that no
 * discovered package owns: the names {@link isUnderPackageRDir} would accept, read from all the
 * paths once. {@link rQualifierLocality} asks about every qualifier of a run; answering each from
 * this set instead of a scan of every path makes the work linear in the paths plus the
 * qualifiers instead of their product.
 */
export function rUnownedPackageDirNames(
  filePaths: Iterable<string>,
  cfg: RPackageConfig | null | undefined,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const filePath of filePaths) {
    const parts = filePath.replace(/\\/g, '/').split('/');
    let owned: boolean | undefined;
    // `R` must be a directory (not the last segment), with the package directory before it.
    for (let i = 0; i + 2 < parts.length; i++) {
      if (parts[i + 1] !== 'R' || names.has(parts[i])) continue;
      owned ??= rFileBelongsToDiscoveredPackage(parts.join('/'), cfg);
      if (owned) break;
      names.add(parts[i]);
    }
  }
  return names;
}

/**
 * Locality of the package named by a qualifier.
 *
 *  - `local`: `pkg` is in `cfg.packages`, or a parsed file sits under a
 *    `<pkg>/R/` directory (a package whose `DESCRIPTION` discovery missed or
 *    that has none; root-level packages are found through `cfg` only);
 *  - `external`: not local, and `cfg` exists and its discovery was complete
 *    (`!cfg.truncated`), so `pkg` provably is not part of the repo. This
 *    includes a complete scan that found no package at all (no `DESCRIPTION`
 *    anywhere): the config is then empty, not absent;
 *  - `unknown`: not found, but discovery was truncated or there is no config
 *    (hand-built callers), so `pkg` may still be a local package that was not seen.
 *
 * One predicate, so the populate step and the veto cannot disagree on "local".
 */
export function rQualifierLocality(
  pkg: string,
  cfg: RPackageConfig | null | undefined,
  parsedFilePaths: ReadonlySet<string>,
  /** {@link rUnownedPackageDirNames} of `parsedFilePaths`, when the caller asks many times. */
  unownedPackageDirNames?: ReadonlySet<string>,
): RQualifierLocality {
  const packageDir = cfg?.packages.get(pkg);
  if (packageDir !== undefined) {
    return cfg.packageUniquenessUnknown || cfg.duplicatePackageDirs?.has(packageDir)
      ? 'unknown'
      : 'local';
  }
  if (unownedPackageDirNames !== undefined) {
    if (unownedPackageDirNames.has(pkg)) return 'local';
  } else {
    for (const filePath of parsedFilePaths) {
      if (isUnderPackageRDir(pkg, filePath, cfg)) return 'local';
    }
  }
  if (cfg === null || cfg === undefined) return 'unknown';
  return cfg.truncated === true ? 'unknown' : 'external';
}

/**
 * Call site → the single definition its `pkg::name()` qualifier names, for the
 * current run. Module state, replaced wholesale by every
 * {@link populateRQualifiedCalls} call. Keyed by file path and start position
 * (the key `free-call-fallback.ts` uses for its handled sites), not by object
 * identity, so it survives the frozen `ParsedFile` copies made after populate.
 */
let preciseBySite: Map<string, SymbolDefinition> = new Map();

/** Why {@link populateRQualifiedCalls} dropped a qualified site. */
export type RQualifiedDropReason =
  /** The package is certainly not a package of the repository (discovery completed). */
  | 'external'
  /** The qualifier names no package that can be read (no locality to decide). */
  | 'unknown-locality'
  /** Locality unknown, and a definition of the name sits under a different package's `DESCRIPTION`. */
  | 'other-package'
  /** Locality unknown, and the caller's scope chain already binds the bare name (a lexical decoy). */
  | 'caller-claims-name'
  /** The named package (or a re-export origin) defines the name more than once. */
  | 'duplicate-definition'
  /** A `::` to a name the package does not provably export, from outside its tree. */
  | 'not-exported'
  /** The local package defines no such name and no re-export chain reaches one. */
  | 'no-definition';

/** The qualified sites dropped by the last pass, in total and by reason. */
export interface RQualifiedDropCounts {
  readonly total: number;
  /** Sites of unknown package locality that were kept for the 0.5 name guess (not dropped). */
  readonly keptUnknownLocality: number;
  readonly byReason: Readonly<Record<RQualifiedDropReason, number>>;
}

const DROP_REASONS: readonly RQualifiedDropReason[] = [
  'external',
  'unknown-locality',
  'other-package',
  'caller-claims-name',
  'duplicate-definition',
  'not-exported',
  'no-definition',
];

const emptyDropTally = (): Record<RQualifiedDropReason, number> => ({
  external: 0,
  'unknown-locality': 0,
  'other-package': 0,
  'caller-claims-name': 0,
  'duplicate-definition': 0,
  'not-exported': 0,
  'no-definition': 0,
});

/** Module state like {@link preciseBySite}: replaced by every {@link populateRQualifiedCalls} call. */
let dropTally: Record<RQualifiedDropReason, number> = emptyDropTally();
let keptUnknownLocality = 0;

/**
 * The qualified call sites the last {@link populateRQualifiedCalls} pass dropped, by reason. A
 * dropped site records no resolution outcome, so this is the only count of them. A snapshot: it
 * is replaced, not accumulated, by the next pass.
 */
export function rQualifiedDropCounts(): RQualifiedDropCounts {
  const byReason = Object.freeze({ ...dropTally });
  let total = 0;
  for (const reason of DROP_REASONS) total += byReason[reason];
  return Object.freeze({ total, keptUnknownLocality, byReason });
}

/** One line for the debug log: the total and the non-zero reasons. */
export function formatRQualifiedDropCounts(counts: RQualifiedDropCounts): string {
  const parts = DROP_REASONS.filter((reason) => counts.byReason[reason] > 0).map(
    (reason) => `${reason} ${counts.byReason[reason]}`,
  );
  const unit = counts.total === 1 ? 'site' : 'sites';
  const kept =
    counts.keptUnknownLocality > 0
      ? `; ${counts.keptUnknownLocality} of unknown locality kept for the name guess`
      : '';
  return `r qualified calls: ${counts.total} ${unit} dropped${parts.length > 0 ? ` (${parts.join(', ')})` : ''}${kept}`;
}

/** Where {@link logRQualifiedDrops} writes: the part of a logger it needs. */
export interface RQualifiedDropSink {
  isLevelEnabled(level: 'debug'): boolean;
  debug(message: string): void;
}

// Built on first use, like the receiver-drop diagnostic: `createLogger` is eager.
let dropLogger: ReturnType<typeof createLogger> | undefined;
const defaultDropSink = (): RQualifiedDropSink =>
  (dropLogger ??= createLogger('r-qualified-drops', {
    debugEnvVar: 'GITNEXUS_DEBUG_R_QUALIFIED_DROPS',
  }));

/** Write the summary of the last pass to `sink` (the opt-in debug logger by default) when any site was dropped. */
export function logRQualifiedDrops(sink: RQualifiedDropSink = defaultDropSink()): void {
  if (!sink.isLevelEnabled('debug')) return;
  const counts = rQualifiedDropCounts();
  if (counts.total > 0 || counts.keptUnknownLocality > 0)
    sink.debug(formatRQualifiedDropCounts(counts));
}

const siteKey = (filePath: string, atRange: { startLine: number; startCol: number }): string =>
  `${filePath}:${atRange.startLine}:${atRange.startCol}`;

function isQualifiedCall(site: ReferenceSite): site is ReferenceSite & {
  readonly rawQualifiedName: string;
} {
  return site.kind === 'call' && site.rawQualifiedName !== undefined;
}

/**
 * Per symbol, every top-level function/class definition (one entry per binding
 * ref, so a same-file redefinition counts twice) of the given package files.
 * Read from Module-scope `local` bindings at extraction time, like
 * `rFileTopLevel`, but keeping the definitions rather than the names. The symbol
 * is the name without the backticks it may be written in, so `pkg::f()` finds
 * `` `f` <- `` and the reverse; definitions spelled both ways count together.
 */
function collectTopLevelDefinitions(files: readonly ParsedFile[]): Map<string, SymbolDefinition[]> {
  const byName = new Map<string, SymbolDefinition[]>();
  for (const parsed of files) {
    const moduleScope = parsed.scopes.find((s) => s.id === parsed.moduleScope);
    if (moduleScope === undefined) continue;
    for (const [name, refs] of moduleScope.bindings) {
      for (const ref of refs) {
        if (ref.origin !== 'local' || !TOP_LEVEL_BINDABLE_TYPES.has(ref.def.type)) continue;
        const symbol = rBareName(name);
        const list = byName.get(symbol);
        if (list === undefined) byName.set(symbol, [ref.def]);
        else list.push(ref.def);
      }
    }
  }
  return byName;
}

/**
 * Decide every qualified call site of `parsedFiles` as described in the file
 * header: drop external, unknown-locality, duplicate-definition and not-reachable sites (in
 * place, through frozen `ParsedFile` copies), record the precise target of every other site.
 * Resets all module state first, so a run never sees the previous run's answers, and builds
 * the pass's export-visibility memo (`rBuildSymbolVisibilityMemo`) before judging any site.
 */
export function populateRQualifiedCalls(
  parsedFiles: ParsedFile[],
  ctx: { readonly resolutionConfig?: unknown },
): void {
  preciseBySite = new Map();
  dropTally = emptyDropTally();
  keptUnknownLocality = 0;
  pruneAmbiguousDottedCalls(parsedFiles);
  const cfg = (ctx.resolutionConfig as RPackageConfig | null | undefined) ?? null;
  if (cfg !== null) {
    rRecordQualifiedDefinitionCounts(cfg, new Map());
    rBuildSymbolVisibilityMemo(parsedFiles, cfg);
  }

  // Packages named by some qualified call, and how local each one is.
  let filePaths: Set<string> | undefined;
  let unownedDirNames: ReadonlySet<string> | undefined;
  const localityByPackage = new Map<string, RQualifierLocality>();
  const localityOf = (pkg: string): RQualifierLocality => {
    let locality = localityByPackage.get(pkg);
    if (locality === undefined) {
      filePaths ??= new Set(parsedFiles.map((p) => p.filePath));
      unownedDirNames ??= rUnownedPackageDirNames(filePaths, cfg);
      locality = rQualifierLocality(pkg, cfg, filePaths, unownedDirNames);
      localityByPackage.set(pkg, locality);
    }
    return locality;
  };
  let hasQualifiedSite = false;
  for (const parsed of parsedFiles) {
    for (const site of parsed.referenceSites) {
      if (!isQualifiedCall(site)) continue;
      hasQualifiedSite = true;
      const pkg = parseRQualifier(site.rawQualifiedName);
      if (pkg !== undefined) localityOf(pkg);
    }
  }
  if (!hasQualifiedSite) return;

  // Top-level definitions of a local package, by name (computed on first use, once per package).
  const definitionsByPackage = new Map<string, Map<string, SymbolDefinition[]>>();
  const definitionsOf = (pkg: string): Map<string, SymbolDefinition[]> => {
    let byName = definitionsByPackage.get(pkg);
    if (byName === undefined) {
      const files: ParsedFile[] = [];
      for (const parsed of parsedFiles) {
        // In the config a package owns its `R/` files (longest-dir wins); otherwise
        // it is local only through the `<pkg>/R/` path, as `rQualifierLocality` decided.
        const inPackage =
          cfg?.packages.has(pkg) === true
            ? rPackageDirForFile(parsed.filePath, cfg)?.name === pkg
            : isUnderPackageRDir(pkg, parsed.filePath, cfg);
        if (inPackage) files.push(parsed);
      }
      byName = collectTopLevelDefinitions(files);
      definitionsByPackage.set(pkg, byName);
    }
    return byName;
  };

  // Every top-level definition in the workspace, by name (first use only): the candidates the
  // name guess can pick from for a site of unknown locality.
  let workspaceDefinitions: Map<string, SymbolDefinition[]> | undefined;
  /** A definition under a registered package that `pkg` is not: provably not `pkg`'s. */
  const belongsToOtherPackage = (def: SymbolDefinition, pkg: string): boolean => {
    const owner = cfg === null ? undefined : rPackageDirForFile(def.filePath, cfg);
    return owner !== undefined && owner.name !== pkg;
  };
  const scopesOfFile = new Map<string, Map<string, ParsedFile['scopes'][number]>>();
  /** Whether the caller's scope chain from `site` upward binds `name`: the lexical tiers win. */
  const callerClaimsName = (parsed: ParsedFile, site: ReferenceSite, name: string): boolean => {
    let scopes = scopesOfFile.get(parsed.filePath);
    if (scopes === undefined) {
      scopes = new Map(parsed.scopes.map((scope) => [scope.id, scope]));
      scopesOfFile.set(parsed.filePath, scopes);
    }
    let scope = scopes.get(site.inScope);
    while (scope !== undefined) {
      if (scope.bindings.has(name) || scope.bindings.has(`\`${name}\``)) return true;
      scope = scope.parent === null ? undefined : scopes.get(scope.parent);
    }
    return false;
  };

  // Decide each site.
  for (let i = 0; i < parsedFiles.length; i++) {
    const parsed = parsedFiles[i];
    const kept: ReferenceSite[] = [];
    for (const site of parsed.referenceSites) {
      if (!isQualifiedCall(site)) {
        kept.push(site);
        continue;
      }
      const pkg = parseRQualifier(site.rawQualifiedName);
      const locality = pkg === undefined ? 'unknown' : localityOf(pkg);
      if (pkg === undefined) {
        dropTally['unknown-locality']++;
        continue;
      }
      if (locality === 'external') {
        dropTally.external++;
        continue;
      }
      if (locality === 'unknown') {
        const symbol = rBareName(site.name);
        if (callerClaimsName(parsed, site, symbol)) {
          dropTally['caller-claims-name']++;
          continue;
        }
        workspaceDefinitions ??= collectTopLevelDefinitions(parsedFiles);
        if (workspaceDefinitions.get(symbol)?.some((def) => belongsToOtherPackage(def, pkg))) {
          dropTally['other-package']++;
          continue;
        }
        keptUnknownLocality++;
        kept.push(site);
        continue;
      }
      const decision = resolveLocalQualifiedSite(
        pkg,
        rBareName(site.name),
        parseRQualifierOperator(site.rawQualifiedName) === ':::',
        parsed.filePath,
      );
      if (typeof decision === 'string') {
        dropTally[decision]++;
        continue;
      }
      preciseBySite.set(siteKey(parsed.filePath, site.atRange), decision);
      kept.push(site);
    }
    if (kept.length !== parsed.referenceSites.length) {
      parsedFiles[i] = Object.freeze({ ...parsed, referenceSites: Object.freeze(kept) });
    }
  }

  logRQualifiedDrops();

  if (cfg !== null) {
    rRecordQualifiedDefinitionCounts(
      cfg,
      new Map(
        [...definitionsByPackage].map(([pkg, byName]) => [
          pkg,
          new Map([...byName].map(([name, defs]) => [name, defs.length])),
        ]),
      ),
    );
  }

  /**
   * The definition `pkg::symbol` (or `pkg:::symbol`) reaches from `callerPath`, or the reason
   * the site must be dropped: no definition and no resolvable re-export, several definitions, or
   * a `::` to a name the package does not make public that the caller, outside the package's
   * tree, cannot reach.
   */
  function resolveLocalQualifiedSite(
    pkg: string,
    symbol: string,
    internal: boolean,
    callerPath: string,
  ): SymbolDefinition | RQualifiedDropReason {
    const found = definitionsOf(pkg).get(symbol) ?? [];
    if (found.length >= 2) return 'duplicate-definition';
    if (found.length === 1) {
      if (internal) return found[0];
      const visibility = rSymbolVisibility(cfg, found[0].filePath, symbol);
      if (visibility === 'public') return found[0];
      const owner = rOwningPackageDir(found[0].filePath, cfg);
      return owner !== undefined && rEnclosingPackageDir(callerPath, cfg) === owner
        ? found[0]
        : 'not-exported';
    }
    // No definition: only a `::` re-export (`export(name)` + `importFrom(origin, name)`)
    // resolves, followed through further local packages that re-export it in turn.
    if (internal || cfg === null) return 'no-definition';
    const visited = new Set<string>([pkg]);
    let current = pkg;
    for (let hop = 0; hop < MAX_REEXPORT_HOPS; hop++) {
      const currentDir = cfg.packages.get(current);
      if (currentDir === undefined) return 'no-definition';
      if (rPackageSymbolVisibility(cfg, currentDir, symbol) !== 'public') return 'no-definition';
      if (cfg.namespaceInfoByPackageDir.get(currentDir)?.hasNamespaceFile !== true)
        return 'no-definition';
      const origin = rReexportOrigin(cfg, currentDir, current, symbol);
      if (origin === undefined || visited.has(origin) || localityOf(origin) !== 'local') {
        return 'no-definition';
      }
      const originDefs = definitionsOf(origin).get(symbol) ?? [];
      if (originDefs.length === 1) return originDefs[0];
      if (originDefs.length >= 2) return 'duplicate-definition';
      visited.add(origin);
      current = origin;
    }
    return 'no-definition';
  }
}

/**
 * `ScopeResolver.resolveQualifiedFreeCall` for R: the definition
 * {@link populateRQualifiedCalls} recorded for this call site, if any.
 *
 * The contract types `site` without its position; the runtime object is the
 * `ReferenceSite`, which has `atRange`. That is read through a narrow cast
 * here instead of widening the shared contract.
 */
export function resolveRQualifiedFreeCall(
  site: object,
  callerParsed: ParsedFile,
): SymbolDefinition | undefined {
  const atRange = (site as { readonly atRange?: { startLine: number; startCol: number } }).atRange;
  return atRange === undefined
    ? undefined
    : preciseBySite.get(siteKey(callerParsed.filePath, atRange));
}
