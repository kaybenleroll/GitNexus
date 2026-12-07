g <- function() 1

caller_a <- function() g()

g <- function() 2

caller_b <- function() g()

local({
  g <- function() 0
  g()
})
