package crypto

import (
	"bytes"
	"testing"
)

func TestSealOpen(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	sealer, err := NewSealer(key)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, nonce, err := sealer.Seal([]byte("routeros-password"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ciphertext, []byte("routeros-password")) {
		t.Fatal("ciphertext contains plaintext")
	}
	plaintext, err := sealer.Open(ciphertext, nonce)
	if err != nil {
		t.Fatal(err)
	}
	if string(plaintext) != "routeros-password" {
		t.Fatalf("unexpected plaintext %q", plaintext)
	}
}

func TestSealOpenWrongKey(t *testing.T) {
	sealer, _ := NewSealer(bytes.Repeat([]byte{1}, 32))
	other, _ := NewSealer(bytes.Repeat([]byte{2}, 32))
	ciphertext, nonce, err := sealer.Seal([]byte("secret"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Open(ciphertext, nonce); err == nil {
		t.Fatal("wrong key must fail")
	}
}

func TestNewSealerKeyLength(t *testing.T) {
	if _, err := NewSealer([]byte("short")); err == nil {
		t.Fatal("short key must fail")
	}
}
