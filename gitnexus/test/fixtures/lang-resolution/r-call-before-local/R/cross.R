# c17: the enclosing definition is in another file: the contract cannot decline the local and
# continue to the global fallback, so the call ends with no edge (documented limit).
c17_f <- function() { xouter(); xouter <- function() 2 }
