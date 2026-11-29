# Top-level definitions: matched against NAMESPACE.
top <- function() 1
priv_top <- function() 2

# A nested function is a local helper of its enclosing function, even when it
# shares its name with an export.
outer <- function() {
  inner <- function() 1
  top <- function() 2
  inner() + top()
}

# R6 members follow their own visibility, not the NAMESPACE.
Counter <- R6::R6Class("Counter",
  public = list(
    run = function() private$secret(),
    top = function() 3
  ),
  private = list(
    secret = function() 4
  )
)

# RefClass and S4 members.
Stack <- setRefClass("Stack",
  fields = list(items = "list"),
  methods = list(
    push = function(x) 1
  )
)

setClass("Shape", slots = c(side = "numeric"))
setGeneric("area", function(shape) standardGeneric("area"))
setMethod("area", "Shape", function(shape) 1)
setGeneric("perimeter", function(shape) standardGeneric("perimeter"))
setMethod("perimeter", "Shape", function(shape) 4)

# A definition inside a top-level block is not inside a function body: it is matched against
# NAMESPACE like any top-level one.
local({
  block_scoped <- function() 1
})
