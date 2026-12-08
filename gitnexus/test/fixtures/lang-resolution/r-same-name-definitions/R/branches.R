if (cond) {
  pick <- function() 1
} else {
  pick <- function() 2
}
use_pick <- function() pick()
pick()
