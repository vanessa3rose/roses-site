import './App.css'
import { Route, Switch } from 'wouter'
import HomePage from './pages/HomePage.jsx';
import ReservationPage from './pages/ReservationPage.jsx';

function App() {
  return (
    <Switch>
      <Route path="/" component={HomePage} />
      {/* <Route path="/reservations" component={ReservationPage} /> */}
      <Route>{() => <HomePage />}</Route>
    </Switch>
  )
}

export default App
