# A call before a local function literal of its name does not reach that literal (probe cases cN).
# Every caller is named `cN_f`; `helper` is the same-file enclosing definition the call must reach.
helper <- function(x) 1
cleanup <- function() 1
helper2 <- function() 1

# c1: the call comes before the local definition: the enclosing `helper` is reached
c1_f <- function(x) { helper(x); helper <- function(y) 2 }
# c2: control, the local definition precedes the call: the local stays the target
c2_f <- function(x) { helper <- function(y) 2; helper(x) }
# c3: a formal of that name is an earlier binding the tool cannot identify: no edge
c3_f <- function(x, helper) { helper(x); helper <- function(y) 2 }
# c4: two literals around the call: the earlier one is reached
c4_f <- function() {
  helper <- function() 1
  helper()
  helper <- function() 2
}
# c5-c7: loops run the definition before the next iteration's call: unchanged
c5_f <- function() { for (i in 1:2) { helper(); helper <- function() 2 } }
c6_f <- function() { while (TRUE) { helper(); helper <- function() 2; break } }
c7_f <- function() { repeat { helper(); helper <- function() 2; break } }
# c8: deferred evaluation: unchanged. c9: a last `finally =` runs in written order
c8_f <- function() { on.exit(cleanup()); cleanup <- function() 2 }
c9_f <- function() { tryCatch(stop("x"), finally = cleanup()); cleanup <- function() 2 }
# c10: a parameter default is evaluated lazily: unchanged
c10_f <- function(a = helper()) { helper <- function() 2; a }
# c11: braces of an NSE call: unchanged
c11_f <- function() { observe({ helper() }); helper <- function() 2 }
# c12: a closure runs later than the frame body: unchanged
c12_f <- function() { g <- function() helper(); helper <- function() 2; g() }
# c13: a formula is not evaluated in place: unchanged
c13_f <- function() { y ~ helper(); helper <- function() 2 }
# c14: a `test_that` block evaluates in place: the enclosing same-file `helper2` is reached
test_that("c14", { helper2(); helper2 <- function() 2 })
# c15: a call written as an infix operator
`%+%` <- function(a, b) 1
c15_f <- function() { 1 %+% 2; `%+%` <- function(a, b) 2 }
# c18-c20: an earlier binding with no definition node: no edge
c18_f <- function(helper = NULL) { helper(); helper <- function() 2 }
c19_f <- function(xs) { for (helper in xs) 1; helper(); helper <- function() 2 }
c20_f <- function() { helper <- function() 1; helper <- identity; helper(); helper <- function() 2 }
# c21-c23: nothing may hold a function before the call: the enclosing definition
c21_f <- function(helper = 1) { helper(); helper <- function() 2 }
c22_f <- function() { helper <- helper(); helper <- function() 2 }
c23_f <- function() { helper(); helper <- function() 2; helper <- identity }
# c24: `finally =` written first still runs after `expr`: unchanged
c24_f <- function() { tryCatch(finally = cleanup(), { 1 }); cleanup <- function() 2 }
# c25-c26: wrappers that evaluate their braces in place: the enclosing definition
c25_f <- function() { force({ helper(1) }); helper <- function(y) 2 }
c26_f <- function() { testthat::expect_error({ helper(1) }); helper <- function(y) 2 }
# c27: a right-assigned function has no definition node: no edge
c27_f <- function() { (function() 1) -> helper; helper(); helper <- function() 2 }
# c28: an earlier `assign` literal is the target, by position
c28_f <- function() {
  assign("helper", function() 1)
  helper()
  helper <- function() 2
}
# c29-c30: an earlier binding with no definition node: no edge
c29_f <- function() { list2env(list(helper = function() 1), environment()); helper(); helper <- function() 2 }
c30_f <- function() { x <- assign("helper", function() 1); helper(); helper <- function() 2 }
# c31: an `assign` after the call, then a constant: the enclosing definition
c31_f <- function() { helper(); assign("helper", function() 2); helper <- 3 }
# c32-c33: run order unknown and only a later `assign`: the enclosing definition, as before
c32_f <- function() { for (i in 1:2) { helper(); assign("helper", function() 2) } }
c33_f <- function() { g <- function() helper(); assign("helper", function() 2); g() }
# c34-c36: R binds nothing here, so the call reaches the enclosing definition
c34_f <- function(x = assign("helper", function() 1)) { helper(1) }
c35_f <- function() { never(assign("helper", function() 1)); helper(1) }
c36_f <- function() { p <- lazy(assign("helper", function() 1)); helper(1) }
# c37: a `with(list())` name is bound before the call: no edge
c37_f <- function() { with(list(helper = identity), { helper(1); helper <- function(y) 2 }) }
