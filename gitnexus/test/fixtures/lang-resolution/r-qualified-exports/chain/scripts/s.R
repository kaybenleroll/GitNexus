# The caller defines its own `fmt` and `g`: decoys no qualified call may reach.
fmt <- function() 0
g <- function() 0
c_one_hop <- function() pkgb::fmt()
c_two_hop <- function() pkga::fmt()
c_three_hop <- function() pkgc::fmt()
c_cycle <- function() cycx::g()
c_external_end <- function() pkgf::fmt()
c_duplicate_end <- function() pkgd1::fmt()
c_unexported_hop <- function() pkgtop::fmt()
c_internal <- function() pkga:::fmt()
