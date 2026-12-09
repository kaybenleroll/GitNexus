# A top-level name defined twice: a call in a block before its local reaches the nearest
# definition that precedes the block.
rpt <- function() 1
test_that("early", { rpt(); rpt <- function() 9 })
rpt <- function() 2
test_that("late", { rpt(); rpt <- function() 9 })
# A call inside a function reaches the last definition.
c16_f <- function() { rpt(); rpt <- function() 9 }
