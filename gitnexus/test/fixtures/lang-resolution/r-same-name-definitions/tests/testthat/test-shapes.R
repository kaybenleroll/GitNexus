local({
  h <- function() 1
  h()
})

local({
  h <- function() 2
  h()
})

testthat::test_that("qualified", {
  q <- function() 1
  q()
})

testthat::test_that("qualified again", {
  q <- function() 2
  q()
})

describe("outer", {
  it("first", {
    h2 <- function() 1
    h2()
  })
  it("second", {
    h2 <- function() 2
    h2()
  })
})

outer <- function() {
  local({
    inner_fn <- function() 1
    inner_fn()
  })
}

suppressWarnings({
  s <- function() 1
})

suppressWarnings({
  s <- function() 2
})
