#include <assert.h>
#include <stdio.h>
#include "progress.h"
int main() {
  InstallProgress p;
  p.observe(100, 100);
  assert(p.target == 10); // Embedded payload copy must not fill the whole bar.
  p.beginExtraction();
  p.observe(70, 100);
  int high = p.target;
  p.observe(0, 100); // Archive progress resets after the embedded payload copy.
  p.observe(5, 100);
  assert(p.target == high);
  p.observe(30000, 30000); // NSIS uses a different scale from the archive plugin.
  assert(p.target == 98);
  for (int i = 0; i < 200; ++i) {
    int previous = p.shown;
    p.tick();
    assert(p.shown >= previous && p.shown <= 98 && p.shown <= previous + 1);
  }
  p.observe(100, 0); p.observe(-1, 100); p.observe(2000000000, 2000000000);
  p.observe(2000000000, 1);
  assert(p.target == 98);
  p.complete(); p.observe(0, 100); p.tick();
  assert(p.shown == 100 && p.target == 100);
  puts("Installer progress: resets, range changes, smooth steps, overflow and completion passed.");
}
