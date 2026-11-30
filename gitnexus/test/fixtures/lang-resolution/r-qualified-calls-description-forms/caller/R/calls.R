# Package discovery is truncated here (deep/a/b/c/impl is below the depth limit), so a qualifier
# that discovery has not registered has unknown locality. The packages below are described by
# unusual DESCRIPTION files; each correct edge is kept and each wrong one is dropped.

# Same-file decoys: a qualified call must never fall back to one of these.
nofield_fn <- function(d) d
odd_fn <- function(d) d
inner_fn <- function(d) d
loose_fn <- function(d) d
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

# `inner_fn` belongs to `innerpkg`, not to the package that contains its directory.
wrong_package_user <- function(d) {
  outerpkg::inner_fn(d)
}

# `loose_fn` is a loose script of no package.
loose_script_user <- function(d) {
  loosepkg::loose_fn(d)
}

# A package that discovery cannot see.
invisible_user <- function(d) {
  invisiblepkg::unk_fn(d)
}
