# Package discovery is truncated here (deep/a/b/c/impl is below the depth limit), so a qualifier
# that discovery has not registered has unknown locality. The packages below are described by
# unusual DESCRIPTION files; each correct edge is kept and each provably wrong one is dropped.

# Same-file decoys: a qualified call must never fall back to one of these.
nofield_fn <- function(d) d
odd_fn <- function(d) d
unk_fn <- function(d) d

# `nofield/DESCRIPTION` has no `Package:` field, so discovery registers nothing; its files sit
# under `nofield/R/`, which names the package.
nofield_user <- function(d) {
  nofield::nofield_fn(d)
}

# `Package:` follows other fields, after a tab, with CRLF line endings and a byte-order mark; the
# directory name differs from the package name.
odd_format_user <- function(d) {
  oddpkg::odd_fn(d)
}

# A DESCRIPTION nested inside another package's tree: each call names its own package.
outer_user <- function(d) {
  outerpkg::outer_fn(d)
}
inner_user <- function(d) {
  innerpkg::inner_fn(d)
}

# `outerpkg` is a registered package that defines no `inner_fn`: the site is dropped.
wrong_package_user <- function(d) {
  outerpkg::inner_fn(d)
}

# `ghostpkg` is not registered (unknown locality), and `inner_fn` sits under `innerpkg`'s
# DESCRIPTION: provably another package's, so the name guess is vetoed.
veto_user <- function(d) {
  ghostpkg::inner_fn(d)
}

# `loose_fn` is a loose script of no package, so `loosepkg` may be a package discovery never saw:
# the edge is kept as a name guess (0.5), not a proven import.
loose_script_user <- function(d) {
  loosepkg::loose_fn(d)
}

# `unk_fn` above is a same-file decoy: the caller's own scope claims the bare name, so the site
# is dropped. (`shadow_user` below shows the veto changes the edge set.)
invisible_user <- function(d) {
  invisiblepkg::unk_fn(d)
}

# Two loose scripts define `dup_fn`: the guess is ambiguous, so there is no edge.
duplicate_user <- function(d) {
  dupepkg::dup_fn(d)
}

# `shadow_fn` is bound inside the caller (a local decoy, not a top-level definition) and defined
# once in a loose script. The qualifier names a package discovery never saw, so the name guess
# picks the loose script; the caller's own scope binds the bare name, so without the veto the
# lexical tiers bind the local decoy ahead of it.
shadow_user <- function(d) {
  shadow_fn <- function(x) x
  shadowpkg::shadow_fn(d)
}
