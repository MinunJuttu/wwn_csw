package main

import (
	"bufio"
	"fmt"
	"github.com/MinunJuttu/wwn_csw/internal/auth"
	"os"
	"strings"
)

func main() {
	p, e := bufio.NewReader(os.Stdin).ReadString('\n')
	if e != nil && p == "" {
		fmt.Fprintln(os.Stderr, "Enter password on stdin")
		os.Exit(1)
	}
	p = strings.TrimSuffix(strings.TrimSuffix(p, "\n"), "\r")
	if len(p) < 8 || len(p) > 72 {
		fmt.Fprintln(os.Stderr, "Password must be 8–72 bytes")
		os.Exit(1)
	}
	h, e := auth.HashPassword(p)
	if e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
	fmt.Println(h)
}
