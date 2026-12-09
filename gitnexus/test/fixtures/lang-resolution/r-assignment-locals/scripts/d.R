# Ordinary assignments bind a name in the function's own frame (probe cases d1-d16).
# Every caller is named `dN_f`; `helper` below is the outer function the edges must or must not reach.
helper <- function(x) 1
some_fn <- function() identity
missing <- function(x) 1

# d1: `<-` of a computed value
d1_f <- function(x) { helper <- identity; helper(x) }
# d2: `=`
d2_f <- function(x) { helper = identity; helper(x) }
# d3: a call result
d3_f <- function(x) { helper <- some_fn(); helper(x) }
# d4: the call comes before the assignment (flow-insensitive: documented as unresolved)
d4_f <- function(x) { helper(x); helper <- identity }
# d5: a conditional assignment
d5_f <- function(x) { if (x) helper <- identity; helper(x) }
# d6: control, the assigned value is a function literal (a real definition)
d6_f <- function(x) { helper <- function(y) 2; helper(x) }
# d7: right assignment
d7_f <- function(x) { identity -> helper; helper(x) }
# d9: control, a parameter
d9_f <- function(x, helper) { helper(x) }
# d11: a qualified call is not read through the local name
d11_f <- function(x) { helper <- identity; pkga::helper(x) }
# d12: the qualifier names nothing exported, and the bare call is shadowed
d12_f <- function(x) { missing <- identity; pkga::missing(x); missing(x) }
# d13: control, a constant is not a function, so R skips it at a call
d13_f <- function(x) { helper <- 2; helper(x) }
# d15: control, `<<-` assigns outward and does not bind here
d15_f <- function(x) { helper <<- identity; helper(x) }
# d16: a nested closure reads the enclosing function's local
d16_f <- function(x) { helper <- identity; d16_g <- function() helper(x); d16_g() }
# d17/d18: a parameter or a `for` variable of the qualified name does not hide the qualified call
d17_f <- function(x, helper) { pkga::helper(x) }
d18_f <- function(xs) { for (helper in xs) pkga::helper(1) }
# d19-d23: each binds `helper` in the frame, so the call below does not reach the outer function.
# d19, d22 and d23 bind a non-function value (a lexical name, no definition); d21 `with(list())`
# binds it while the expression runs.
d19_f <- function(x) { assign("helper", identity); helper(x) }
d20_f <- function(x) { local({ helper <- identity; helper(x) }) }
d21_f <- function(x) { with(list(helper = identity), helper(x)) }
d22_f <- function(x) { delayedAssign("helper", identity); helper(x) }
d23_f <- function(x) { list2env(list(helper = identity), environment()); helper(x) }
d23b_f <- function(x) { list2env(list(helper = 2), environment()); helper(x) }
# d24: `assign` of a function literal defines a local function; calls in its body belong to it
d24_f <- function(x) { assign("helper", function(y) some_fn()); helper(x) }
# d25: a call before the `assign` is not bound to the later local (call-before-definition rule)
d25_f <- function(x) { helper(x); assign("helper", function(y) 2) }
# d26: `delayedAssign` of a function literal
d26_f <- function(x) { delayedAssign("helper", function(y) 3); helper(x) }
# d27-d34: negative controls, no new binding: the call keeps reaching the outer function
d27_f <- function(x) { nm <- "helper"; assign(nm, function(y) 4); helper(x) }
d28_f <- function(x, e) { assign("helper", function(y) 5, envir = e); helper(x) }
d29_f <- function(x) { assign("helper", function(y) 6, pos = 1); helper(x) }
d30_f <- function(x) { assign("helper", function(y) 7, inherits = TRUE); helper(x) }
d31_f <- function(x, e) { delayedAssign("helper", function(y) 8, eval.env = e); helper(x) }
d32_f <- function(x) { list2env(list(helper = identity)); helper(x) }
d33_f <- function(x) { list2env(list(helper = identity), new.env()); helper(x) }
d34_f <- function(x) { list2env(list(helper = identity), envir = NULL); helper(x) }
# d35: no outer function of that name: the call still binds the assigned local
d35_f <- function(x) { assign("only_here", function(y) 1); only_here(x) }
# d36-d39: `with(list(helper = ..), expr)` binds the name inside `expr` only
d36_f <- function(x) { with(list(helper = identity), x); helper(x) }
d37_f <- function(x) { with(list(helper = identity), { helper(x) }) }
d38_f <- function(x) { with(list(helper = identity), { x }); helper(x) }
d39_f <- function(x) { with(list(helper = identity), with(list(a = x), helper(x))) }
d40_f <- function(x) { with(list(a = x), { with(list(helper = identity), x); helper(x) }) }
# d41-d43: nothing is bound: a data object, a constant, an unnamed value
d41_f <- function(x, df) { with(df, helper(x)) }
d42_f <- function(x) { with(list(helper = 2), helper(x)) }
d43_f <- function(x) { with(list(identity), helper(x)) }
# d44: a function literal in the list has no node of its own: the name only blocks
d44_f <- function(x) { with(list(helper = function(y) 1), helper(x)) }
# d45-d46: another name in the list, and the list's own values, resolve as before
d45_f <- function(x) { with(list(other = identity), helper(x)) }
d46_f <- function(x) { with(list(helper = helper(x)), x) }
d47_f <- function(x) { base::with(data = list(helper = identity), expr = helper(x)) }
