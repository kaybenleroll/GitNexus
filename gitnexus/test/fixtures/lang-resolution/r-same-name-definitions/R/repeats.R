AC <- R6Class("AC", public = list(x = function() 1))

g <- function() 1

g()

caller_one <- function() g()

AC <- R6Class("AC", public = list(y = function() 2))

g <- function() if (FALSE) g() else 2

g()

caller_two <- function() g()

AC <- R6Class("AC", public = list(z = function() 3))

g <- function() 3

g()

use_value <- function() lapply(1:2, g)
