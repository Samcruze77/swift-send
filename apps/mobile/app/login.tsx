import React, { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { Screen, Card, Button, Notice, s, colors } from '../src/ui';
import { useSession } from '../src/session';

export default function Login() {
  const { login } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try { await login(email, password); } // the root guard redirects to the right workspace
    catch (e) { setError(e instanceof Error ? e.message : 'Sign in failed'); }
    finally { setBusy(false); }
  };

  return (
    <Screen>
      <View style={{ height: 40 }} />
      <Text style={s.h1}>SwiftSend</Text>
      <Text style={s.muted}>Sign in as a customer or rider.</Text>
      <Card>
        <TextInput style={s.input} placeholder="Email" placeholderTextColor={colors.faint} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
        <TextInput style={s.input} placeholder="Password" placeholderTextColor={colors.faint} secureTextEntry value={password} onChangeText={setPassword} onSubmitEditing={submit} />
        {error ? <Notice text={error} /> : null}
        <Button title="Sign in" onPress={submit} busy={busy} disabled={!email || !password} />
      </Card>
    </Screen>
  );
}
