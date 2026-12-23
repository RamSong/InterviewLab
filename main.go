package main

import (
	"flag"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8866", "listen address")
	flag.Parse()
	must(InitPaths())
	runServer(*addr)
}
