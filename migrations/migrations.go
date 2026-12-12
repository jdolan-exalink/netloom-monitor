// Package migrations embeds the SQL migrations so the core binary can run
// them at startup without relying on the working directory.
package migrations

import "embed"

// FS contains every migration in lexical order.
//
//go:embed *.sql
var FS embed.FS
