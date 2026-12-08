run <- function() 1
S <- R6Class("S", public = list(run = function() 0))
run <- function() 2
caller_run <- function() run()
