// SPDX-License-Identifier: MIT
#import <AppKit/AppKit.h>

// Linking the test product installs the observer. Only its own tests supply
// alternate readings to reproduce WindowServer lag without a timing race.
NS_ASSUME_NONNULL_BEGIN
NSString * _Nullable WindowTestObserverFailure(NSString *name, NSSet<NSNumber *> *before,
    NSArray<NSWindow *> *(^windows)(void), NSSet<NSNumber *> *(^onScreen)(void));
NS_ASSUME_NONNULL_END
