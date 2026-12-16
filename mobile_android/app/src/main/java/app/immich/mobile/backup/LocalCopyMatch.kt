package app.immich.mobile.backup

/**
 * Which of the [files] of the phone stands for a photo or video of the server that is called [name]: the one with exactly that file
 * name. Null when the name is not known, when no file has it, and when several do (the same name in two albums): which of them it is
 * cannot be told from the name, so the server's copy is shown instead of a guess.
 */
fun <T> pickLocalCopy(name: String?, files: List<T>, nameOf: (T) -> String): T? =
    if (name.isNullOrEmpty()) null else files.singleOrNull { nameOf(it) == name }
