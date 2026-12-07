test_that("first clone", {
  AC <- R6Class("AC", public = list(x = function() 1, y = 1))
  u <- AC$new()
  u$x()
})

test_that("second clone", {
  AC <- R6Class("AC", public = list(x = function() 1, y = 1))
  u <- AC$new()
  u$x()
})

test_that("third clone", {
  AC <- R6Class("AC", public = list(x = function() 1, y = 1))
  u <- AC$new()
  u$x()
})
