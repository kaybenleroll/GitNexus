test_that("a plain helper", {
  f <- function() 1
  f()
})

test_that("a helper that sets up a namespace", {
  f <- function() local_namespace()
  f()
})
