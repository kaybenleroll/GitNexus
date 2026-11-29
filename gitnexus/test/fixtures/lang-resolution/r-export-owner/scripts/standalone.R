# Outside every package's R/ directory: nothing is matched against NAMESPACE, but the
# member and nested-function rules still apply.
run_all <- function() {
  step <- function() 1
  step()
}

Worker <- R6::R6Class("Worker",
  public = list(
    go = function() private$hidden()
  ),
  private = list(
    hidden = function() 1
  )
)
