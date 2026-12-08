package utils

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// ValidDisplayName reports whether a display name is safe, allowing empty for reset.
func ValidDisplayName(name string) bool {
	return utf8.ValidString(name) && utf8.RuneCountInString(name) <= 100 && strings.IndexFunc(name, unicode.IsControl) == -1
}
