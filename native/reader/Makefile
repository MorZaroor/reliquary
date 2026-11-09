CC ?= cc
CFLAGS ?= -O2 -Wall -Wextra -std=c11
TARGET := reliquary-reader

.PHONY: all clean
all: $(TARGET)

$(TARGET): reader.c
	$(CC) $(CFLAGS) -o $@ reader.c

clean:
	rm -f $(TARGET)
