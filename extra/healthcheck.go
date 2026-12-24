/*
 * Built from source in docker/Dockerfile.
 * This script should be run after a period of time (180s), because the server may need some time to prepare.
 */
package main

import (
	"crypto/tls"
	"io/ioutil"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

// setting reads KONTAMA_<name>
func setting(name string) string {
	return os.Getenv("KONTAMA_" + name)
}

// checkHost returns the address to check for the address the server binds to
// (KONTAMA_HOSTNAME): loopback when it binds to all interfaces or to none named
func checkHost(hostname string) string {
	hostname = strings.TrimSuffix(strings.TrimPrefix(hostname, "["), "]")
	switch hostname {
	case "", "0.0.0.0":
		return "127.0.0.1"
	case "::":
		return "::1"
	}
	return hostname
}

func main() {
	// Is K8S + "kontama" as the container name
	// See https://github.com/louislam/uptime-kuma/pull/2083
	isK8s := strings.HasPrefix(setting("PORT"), "tcp://")

	// process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
	http.DefaultTransport.(*http.Transport).TLSClientConfig = &tls.Config{
		InsecureSkipVerify: true,
	}

	client := http.Client{
		Timeout: 28 * time.Second,
	}

	sslKey := setting("SSL_KEY")
	sslCert := setting("SSL_CERT")

	hostname := checkHost(setting("HOSTNAME"))

	port := ""
	// KONTAMA_PORT is override by K8S unexpectedly,
	if !isK8s {
		port = setting("PORT")
	}
	if len(port) == 0 {
		port = "5001"
	}

	protocol := ""
	if len(sslKey) != 0 && len(sslCert) != 0 {
		protocol = "https"
	} else {
		protocol = "http"
	}

	// JoinHostPort puts an IPv6 address in brackets
	url := protocol + "://" + net.JoinHostPort(hostname, port)

	log.Println("Checking " + url)
	resp, err := client.Get(url)

	if err != nil {
		log.Fatalln(err)
	}

	defer resp.Body.Close()

	_, err = ioutil.ReadAll(resp.Body)

	if err != nil {
		log.Fatalln(err)
	}

	// An error page (such as a 500 or a proxy's 502) means the server isn't healthy either
	if resp.StatusCode >= 400 {
		log.Fatalf("Health Check failed [Res Code: %d]\n", resp.StatusCode)
	}

	log.Printf("Health Check OK [Res Code: %d]\n", resp.StatusCode)

}
