on run
    set launcher to (POSIX path of (path to home folder)) & ".local/bin/mio"
    do shell script "exec " & quoted form of launcher & " open"
end run
