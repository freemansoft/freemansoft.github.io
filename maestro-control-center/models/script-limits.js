// The script language's limits on each family of Maestro, section 6.d of Pololu's user's guide;
// the one place they're kept. The model files take theirs from here, and so do the compiler
// and the stack analyzer, which are told only whether the script is for a Mini. The stack size
// also limits how many numbers can be in a row (they become one instruction). The Micro's last
// subroutine opcode, 0xFF, is refused by Pololu's compiler, so it takes 127 subroutines
// although Pololu says 128.
export const SCRIPT_LIMITS = {
  micro: { name: "Micro Maestro", stack: 32, callStack: 10, subroutines: 127 },
  mini: { name: "Mini Maestro", stack: 126, callStack: 126, subroutines: Infinity },
};
