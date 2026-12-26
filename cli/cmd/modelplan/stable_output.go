// SPDX-License-Identifier: MIT
package main

import "github.com/modelplan/modelplan/cli/internal/consent"

// outputBuiltHook runs after a command's output is built and before its consent is checked again
// (tests only: a withdrawal another process commits in that gap must not be printed over).
var outputBuiltHook func()

// stableOutput builds what a command prints under one admission and checks the consent again as its
// last step, so the caller prints the result and reads nothing more. A consent change during the
// build discards the result and builds once more. After a second change, or when the consent store
// cannot be read, build runs with every reader off and final set: it returns only what needs no
// reader. build must not print, and must not keep state from a discarded run.
func stableOutput[T any](build func(admission consent.Admission, final bool) T) T {
	return stableOutputBeforeCheck(build, nil)
}

// beforeCheck runs after the output is built, once per attempt, before the
// final consent check. It may wait, but must leave no marks on a discarded run.
func stableOutputBeforeCheck[T any](build func(consent.Admission, bool) T, beforeCheck func(T)) T {
	return consent.BuildStable(func(admission consent.Admission) T {
		v := build(admission, false)
		if outputBuiltHook != nil {
			outputBuiltHook()
		}
		if beforeCheck != nil {
			beforeCheck(v)
		}
		return v
	}, func(admission consent.Admission) T {
		return build(consent.NewAdmission(admission.State(), consent.Off), true)
	})
}
