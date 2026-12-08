bound <- function() 1
test_that("early", { bound() })
bound <- function() 2
test_that("late", { bound() })
